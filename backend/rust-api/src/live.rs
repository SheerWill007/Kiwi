//! News for open wallets. A message says that something is new and not what it is, so the wallet asks for it with its
//! session as always.

use std::time::Duration;

use alloy_primitives::Address;
use axum::{
    extract::{
        State, WebSocketUpgrade,
        ws::{Message, WebSocket},
    },
    response::Response,
};
use common::cache::News;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use tokio::{
    sync::broadcast::{Receiver, error::RecvError},
    time::{interval_at, sleep, timeout},
};
use utoipa::ToSchema;

use crate::{
    account::{Notifications, load_notifications},
    app::App,
    error::{ErrorBody, ErrorCode},
    gate::{Client, allow},
    session::Session,
};

/// How often one client may connect in a minute.
const CONNECTIONS: u64 = 30;
const TIME_TO_SIGN_IN: Duration = Duration::from_secs(10);
/// Keeps the connection open, and notices if the session has ended or the other side is gone.
const HEARTBEAT: Duration = Duration::from_secs(20);
const MAX_MESSAGE: usize = 1024;

/// The first message of the wallet. Browsers cannot send a header with a WebSocket, and an address with a token in it
/// would end up in logs.
#[derive(Deserialize, ToSchema)]
#[serde(deny_unknown_fields)]
pub struct Hello {
    pub token: String,
}

/// What the server sends.
#[derive(Serialize, ToSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LiveMessage {
    /// The session is valid. News follow.
    Ready,
    /// There are new payments. `notify` says whether the user wants to be told.
    Transfers {
        #[serde(rename = "chainId")]
        chain_id: i64,
        notify: bool,
    },
    /// Somebody may spend a token, or no longer.
    Approvals {
        #[serde(rename = "chainId")]
        chain_id: i64,
        notify: bool,
    },
    /// A transaction is through, has failed, or was given up.
    Transaction {
        #[serde(rename = "chainId")]
        chain_id: i64,
        hash: String,
        notify: bool,
    },
    /// Some news got lost, so everything should be loaded again.
    Everything,
}

/// Get news as they happen
///
/// This is a WebSocket. The first message has to be the token. After that the server sends news.
#[utoipa::path(
    get,
    path = "/live",
    operation_id = "live",
    tag = "account",
    responses(
        (status = SWITCHING_PROTOCOLS, description = "Send the token now", body = LiveMessage),
        (status = TOO_MANY_REQUESTS, description = "Too many connections", body = ErrorBody),
    )
)]
pub async fn live(
    State(app): State<App>,
    Client(client): Client,
    upgrade: Result<WebSocketUpgrade, axum::extract::ws::rejection::WebSocketUpgradeRejection>,
) -> Result<Response, ErrorCode> {
    let upgrade = upgrade.map_err(|_| ErrorCode::InvalidRequest)?;
    allow(&app, "live", client, CONNECTIONS).await?;
    Ok(upgrade
        .max_message_size(MAX_MESSAGE)
        .max_frame_size(MAX_MESSAGE)
        .on_upgrade(|socket| serve(app, socket)))
}

async fn serve(app: App, mut socket: WebSocket) {
    // Listening starts before the session is checked, so that nothing gets lost in between.
    let mut news = app.news.subscribe();
    let Some((token, session)) = sign_in(&app, &mut socket).await else {
        return;
    };
    if send(&mut socket, &LiveMessage::Ready).await.is_err() {
        return;
    }
    let mut heartbeat = interval_at(tokio::time::Instant::now() + HEARTBEAT, HEARTBEAT);
    loop {
        let message = tokio::select! {
            message = next_for(&mut news, session.address) => match message {
                Some(Some(news)) => {
                    // Read every time, because the user may have changed it since the last message.
                    let Ok(wanted) = load_notifications(&app, session.user_id).await else {
                        return;
                    };
                    describe(news, wanted)
                }
                Some(None) => LiveMessage::Everything,
                None => return,
            },
            // Answers to our pings, or the end. The wallet has nothing else to say.
            incoming = socket.next() => match incoming {
                Some(Ok(Message::Close(_)) | Err(_)) | None => return,
                Some(Ok(_)) => continue,
            },
            _ = heartbeat.tick() => {
                let is_over = Session::find(&app, &token).await.is_err();
                if is_over || socket.send(Message::Ping(Vec::new().into())).await.is_err() {
                    return;
                }
                continue;
            }
        };
        if send(&mut socket, &message).await.is_err() {
            return;
        }
    }
}

async fn sign_in(app: &App, socket: &mut WebSocket) -> Option<(String, Session)> {
    let first = timeout(TIME_TO_SIGN_IN, socket.next()).await.ok()??.ok()?;
    let hello: Hello = serde_json::from_str(first.to_text().ok()?).ok()?;
    let session = Session::find(app, &hello.token).await.ok()?;
    Some((hello.token, session))
}

/// The next news about this account. `Some(None)` means that some got lost.
async fn next_for(news: &mut Receiver<(Address, News)>, address: Address) -> Option<Option<News>> {
    loop {
        match news.recv().await {
            Ok((account, news)) if account == address => return Some(Some(news)),
            Ok(_) => {}
            Err(RecvError::Lagged(_)) => return Some(None),
            Err(RecvError::Closed) => return None,
        }
    }
}

fn describe(news: News, wanted: Notifications) -> LiveMessage {
    match news {
        News::Transfers { chain_id } => LiveMessage::Transfers {
            chain_id,
            notify: wanted.incoming,
        },
        News::Approvals { chain_id } => LiveMessage::Approvals {
            chain_id,
            notify: wanted.approvals,
        },
        News::Transaction { chain_id, hash } => LiveMessage::Transaction {
            chain_id,
            hash: hash.to_string(),
            notify: wanted.finished,
        },
    }
}

async fn send(socket: &mut WebSocket, message: &LiveMessage) -> Result<(), axum::Error> {
    socket
        .send(Message::Text(
            serde_json::to_string(message).unwrap_or_default().into(),
        ))
        .await
}

/// Passes on what the indexer announces. If Redis goes away, this comes back when it does.
pub async fn relay(app: App) {
    loop {
        match app.cache.listen().await {
            Ok(news) => {
                let mut news = std::pin::pin!(news);
                while let Some(one) = news.next().await {
                    // Nobody may be listening right now, and that is fine.
                    let _ = app.news.send(one);
                }
            }
            Err(error) => {
                let _ = ErrorCode::from(error);
            }
        }
        sleep(Duration::from_secs(3)).await;
    }
}
