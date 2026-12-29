#![allow(
    clippy::unwrap_used,
    clippy::missing_panics_doc,
    reason = "a failed unwrap is a failed test"
)]

mod support;

use std::{
    io::Cursor,
    sync::{Arc, Mutex},
};

use axum::{
    Router,
    extract::Request,
    http::{Method, StatusCode, header},
    response::{IntoResponse, Response},
};
use common::database::MIGRATIONS;
use http_body_util::BodyExt;
use image::{GenericImageView, ImageFormat, RgbaImage};
use serde_json::{Value, json};
use sqlx::PgPool;
use support::{Api, Wallet, request};
use tokio::net::TcpListener;
use tower::ServiceExt;
use uuid::Uuid;

const CARDS: &str = "0x1111111111111111111111111111111111111111";
const STAMPS: &str = "0x2222222222222222222222222222222222222222";
const KEY: &str = "a-key-of-the-operator";

/// A request: the path with everything after it, and the key.
type Asked = (String, Option<String>);

/// A company that knows who owns what, and a website of somebody who makes NFTs. Both note who comes.
#[derive(Clone, Default)]
struct Company {
    address: String,
    /// The answer for each page. The first one has no name.
    pages: Arc<Mutex<Vec<(&'static str, Value)>>>,
    files: Arc<Mutex<Vec<(&'static str, Answer)>>>,
    asked: Arc<Mutex<Vec<Asked>>>,
}

#[derive(Clone)]
enum Answer {
    File(Vec<u8>),
    Redirect(String),
    Nothing,
}

impl Company {
    async fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let company = Self {
            address: format!("http://{}", listener.local_addr().unwrap()),
            ..Self::default()
        };
        let this = company.clone();
        let app = Router::new().fallback(async move |request: Request| this.answer(&request));
        tokio::spawn(async move { axum::serve(listener, app).await });
        company
    }

    fn answer(&self, request: &Request) -> Response {
        let key = request
            .headers()
            .get(header::AUTHORIZATION)
            .map(|value| value.to_str().unwrap().to_owned());
        self.asked
            .lock()
            .unwrap()
            .push((request.uri().to_string(), key));
        let path = request.uri().path();
        if path == "/nft/v3/getNFTsForOwner" {
            let query = request.uri().query().unwrap_or_default();
            let page = query
                .split('&')
                .find_map(|part| part.strip_prefix("pageKey="))
                .unwrap_or_default();
            let pages = self.pages.lock().unwrap();
            return match pages.iter().rfind(|(name, _)| *name == page) {
                Some((_, answer)) if !answer.is_null() => {
                    axum::Json(answer.clone()).into_response()
                }
                _ => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
            };
        }
        let files = self.files.lock().unwrap();
        match files
            .iter()
            .rfind(|(name, _)| path == format!("/copies/{name}"))
        {
            Some((_, Answer::File(file))) => file.clone().into_response(),
            Some((_, Answer::Redirect(to))) => {
                (StatusCode::FOUND, [(header::LOCATION, to.clone())]).into_response()
            }
            _ => StatusCode::NOT_FOUND.into_response(),
        }
    }

    fn page(&self, name: &'static str, answer: Value) {
        self.pages.lock().unwrap().push((name, answer));
    }

    fn file(&self, name: &'static str, answer: Answer) {
        self.files.lock().unwrap().push((name, answer));
    }

    fn asked(&self) -> Vec<Asked> {
        self.asked.lock().unwrap().clone()
    }

    /// An API that asks this company.
    async fn api(&self, pool: PgPool) -> Api {
        let address = self.address.clone();
        Api::with(pool, common::networks::known(), move |name| match name {
            "KIWI_ALCHEMY_KEY" => Some(KEY.to_owned()),
            "KIWI_ALCHEMY_URL" => Some(address.clone()),
            _ => None,
        })
        .await
    }

    /// An NFT as the company describes it, with copies of its picture under this name.
    fn nft(&self, contract: &str, id: &str, copy: &str) -> Value {
        json!({
            "contract": {
                "address": contract, "name": "Kiwi Cards", "openSeaMetadata": { "safelistRequestStatus": "verified" }
            },
            "tokenId": id, "tokenType": "ERC721", "name": format!("Card {id}"), "description": "A card.",
            "image": {
                "thumbnailUrl": format!("{}/copies/{copy}", self.address),
                "pngUrl": format!("{}/copies/{copy}", self.address)
            },
            "raw": { "metadata": { "attributes": [{ "trait_type": "Fruit", "value": "Kiwi" }] } }
        })
    }
}

fn png(width: u32, height: u32) -> Answer {
    let mut file = Cursor::new(Vec::new());
    RgbaImage::from_pixel(width, height, image::Rgba([200, 240, 60, 255]))
        .write_to(&mut file, ImageFormat::Png)
        .unwrap();
    Answer::File(file.into_inner())
}

/// Asks for a picture, and returns the status, the type and the file.
async fn picture(api: &Api, wallet: &Wallet, path: &str) -> (StatusCode, String, Vec<u8>) {
    let request = request(
        Method::GET,
        &format!("/account/nfts/{path}"),
        wallet.token.as_deref(),
        None,
    );
    let response = api.router.clone().oneshot(request).await.unwrap();
    let (parts, body) = response.into_parts();
    let kind = parts.headers[header::CONTENT_TYPE]
        .to_str()
        .unwrap()
        .to_owned();
    (
        parts.status,
        kind,
        body.collect().await.unwrap().to_bytes().to_vec(),
    )
}

async fn list(api: &Api, wallet: &Wallet, query: &str) -> (StatusCode, Value) {
    api.ask(wallet, Method::GET, &format!("/account/nfts?{query}"), None)
        .await
}

#[sqlx::test(migrator = "MIGRATIONS")]
async fn a_server_without_a_provider_says_so(pool: PgPool) {
    let api = Api::start(pool).await;
    let wallet = api.connected(1).await;

    let (status, body) = list(&api, &wallet, "chainId=1").await;
    assert_eq!(
        (status, &body["code"]),
        (StatusCode::NOT_FOUND, &json!("not_found"))
    );
    let (status, ..) = picture(&api, &wallet, &format!("1/{CARDS}/1/picture")).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[sqlx::test(migrator = "MIGRATIONS")]
async fn the_list_is_about_the_account_of_the_session(pool: PgPool) {
    let company = Company::start().await;
    company.page(
        "",
        json!({ "ownedNfts": [company.nft(CARDS, "7", "a"), { "strange": true }], "pageKey": "next+1=" }),
    );
    company.page(
        "next%2B1%3D",
        json!({ "ownedNfts": [company.nft(STAMPS, "8", "a")] }),
    );
    let api = company.api(pool).await;
    let wallet = api.connected(1).await;

    let (status, body) = list(&api, &wallet, "chainId=137").await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(
        body,
        json!({
            "nfts": [{
                "contract": CARDS, "id": "7", "standard": "erc721", "collection": "Kiwi Cards", "name": "Card 7",
                "description": "A card.", "traits": [{ "name": "Fruit", "value": "Kiwi" }], "isKnown": true,
                "hasPicture": true
            }],
            "next": "next+1=", "isCurrent": true
        })
    );
    let (_, body) = list(&api, &wallet, "chainId=137&page=next%2B1%3D").await;
    assert_eq!(body["nfts"][0]["contract"], STAMPS);
    assert_eq!(body["next"], Value::Null);
    // The same questions again are answered from memory.
    list(&api, &wallet, "chainId=137").await;

    let asked = company.asked();
    assert_eq!(asked.len(), 2);
    for (address, key) in asked {
        assert!(
            address.contains(&format!("owner={}", wallet.address)),
            "{address}"
        );
        assert_eq!(key, Some(format!("Bearer {KEY}")));
        // Addresses end up in logs.
        assert!(!address.contains(KEY));
    }
}

#[sqlx::test(migrator = "MIGRATIONS")]
async fn nobody_gets_a_list_without_signing_in_or_with_a_strange_question(pool: PgPool) {
    let company = Company::start().await;
    company.page("", json!({ "ownedNfts": [] }));
    let api = company.api(pool).await;
    let wallet = api.connected(1).await;

    let (status, _) = api.get("/account/nfts?chainId=1").await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    for (query, expected) in [
        ("", StatusCode::BAD_REQUEST),
        ("chainId=one", StatusCode::BAD_REQUEST),
        ("chainId=1&owner=0x", StatusCode::BAD_REQUEST),
        ("chainId=1&page=a%26owner%3D0x", StatusCode::BAD_REQUEST),
        ("chainId=1&page=", StatusCode::BAD_REQUEST),
        ("chainId=999", StatusCode::NOT_FOUND),
    ] {
        let (status, _) = list(&api, &wallet, query).await;
        assert_eq!(status, expected, "{query}");
    }
    assert_eq!(company.asked().len(), 0);
}

#[sqlx::test(migrator = "MIGRATIONS")]
async fn if_the_company_is_silent_there_is_still_what_it_said_earlier(pool: PgPool) {
    let company = Company::start().await;
    company.page(
        "",
        json!({ "ownedNfts": [company.nft(CARDS, "7", "a")], "pageKey": "more" }),
    );
    let api = company.api(pool.clone()).await;
    let (wallet, other) = (api.connected(1).await, api.connected(2).await);
    let (_, first) = list(&api, &wallet, "chainId=1").await;

    company.page("", Value::Null);
    let user: Uuid = sqlx::query_scalar("SELECT id FROM users WHERE address = $1")
        .bind(wallet.address.as_slice())
        .fetch_one(&pool)
        .await
        .unwrap();
    let forgotten: Option<Value> = api
        .app
        .cache
        .take(&format!("nfts:{user}:1:"))
        .await
        .unwrap();
    assert!(forgotten.is_some());

    let (status, body) = list(&api, &wallet, "chainId=1").await;
    assert_eq!(
        (status, &body["isCurrent"]),
        (StatusCode::OK, &json!(false))
    );
    assert_eq!(body["nfts"], first["nfts"]);
    assert_eq!(body["next"], Value::Null);
    // There is nothing for a later page, another network, or somebody else.
    for (wallet, query) in [
        (&wallet, "chainId=1&page=more"),
        (&wallet, "chainId=10"),
        (&other, "chainId=1"),
    ] {
        let (status, _) = list(&api, wallet, query).await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{query}");
    }
}

#[sqlx::test(migrator = "MIGRATIONS")]
async fn a_picture_is_drawn_again_and_kept(pool: PgPool) {
    let company = Company::start().await;
    company.page("", json!({ "ownedNfts": [company.nft(CARDS, "7", "a")] }));
    company.file("a", png(1000, 500));
    let api = company.api(pool.clone()).await;
    let (wallet, other) = (api.connected(1).await, api.connected(2).await);
    let path = format!("1/{CARDS}/7/picture");
    // Nobody can ask for the picture of something that the server has not listed for them.
    let (status, ..) = picture(&api, &wallet, &path).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    list(&api, &wallet, "chainId=1").await;

    let size = async |path: &str| {
        let (status, kind, file) = picture(&api, &wallet, path).await;
        assert_eq!((status, kind.as_str()), (StatusCode::OK, "image/jpeg"));
        assert_eq!(image::guess_format(&file).unwrap(), ImageFormat::Jpeg);
        image::load_from_memory(&file).unwrap().dimensions()
    };
    assert_eq!(size(&path).await, (256, 128));
    let asked = company.asked().len();
    assert_eq!(size(&path).await, (256, 128));
    assert_eq!(company.asked().len(), asked, "the small one is kept");
    assert_eq!(size(&format!("{path}?isLarge=true")).await, (640, 320));

    let (status, ..) = picture(&api, &other, &path).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    for wrong in [
        format!("10/{CARDS}/7/picture"),
        format!("1/{CARDS}/8/picture"),
        format!("1/{STAMPS}/7/picture"),
        "1/0x11/7/picture".to_owned(),
        format!("1/{CARDS}/seven/picture"),
    ] {
        let (status, ..) = picture(&api, &wallet, &wrong).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{wrong}");
    }
    // The company needs no key for its copies, so they do not get one.
    assert!(
        company
            .asked()
            .iter()
            .filter(|(path, _)| path.starts_with("/copies/"))
            .all(|(_, key)| key.is_none())
    );

    // Leaving takes the picture along.
    api.ask(&wallet, Method::DELETE, "/me", None).await;
    let left: i64 = sqlx::query_scalar("SELECT count(*) FROM nft_metadata")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(left, 0);
}

#[sqlx::test(migrator = "MIGRATIONS")]
async fn nothing_hostile_gets_through_and_the_creator_never_gets_a_visit(pool: PgPool) {
    let (company, creator) = (Company::start().await, Company::start().await);
    creator.file("1", png(10, 10));
    let elsewhere = format!("{}/copies/1", creator.address);
    let mut foreign = company.nft(CARDS, "1", "a");
    foreign["image"] = json!({
        "thumbnailUrl": elsewhere, "pngUrl": elsewhere, "cachedUrl": elsewhere, "originalUrl": elsewhere
    });
    foreign["tokenUri"] = json!(elsewhere);
    foreign["raw"]["metadata"]["image"] = json!(elsewhere);
    let hostile = [
        ("2", Answer::Redirect(elsewhere.clone())),
        ("3", Answer::File(b"<svg onload='alert(1)'/>".to_vec())),
        (
            "4",
            Answer::File(b"<!doctype html><script>alert(1)</script>".to_vec()),
        ),
        ("5", Answer::Nothing),
        ("6", Answer::File(vec![0x89; 11_000_000])),
    ];
    let mut nfts = vec![foreign];
    for (id, answer) in hostile {
        nfts.push(company.nft(CARDS, id, id));
        company.file(id, answer);
    }
    company.page("", json!({ "ownedNfts": nfts }));
    let api = company.api(pool.clone()).await;
    let wallet = api.connected(1).await;
    let (_, body) = list(&api, &wallet, "chainId=1").await;
    assert_eq!(body["nfts"].as_array().unwrap().len(), 6);
    assert_eq!(body["nfts"][0]["hasPicture"], false);

    for id in 1..=6 {
        for size in ["", "?isLarge=true"] {
            let path = format!("1/{CARDS}/{id}/picture{size}");
            let (status, kind, _) = picture(&api, &wallet, &path).await;
            assert!(
                [StatusCode::NOT_FOUND, StatusCode::SERVICE_UNAVAILABLE].contains(&status),
                "{path}: {status}"
            );
            assert_eq!(kind, "application/json");
        }
    }
    assert_eq!(creator.asked(), []);

    // Not even if the address of the creator gets into the database some other way.
    sqlx::query("UPDATE nft_metadata SET small_copy = $1, large_copy = $1")
        .bind(&elsewhere)
        .execute(&pool)
        .await
        .unwrap();
    for size in ["", "?isLarge=true"] {
        let (status, ..) = picture(&api, &wallet, &format!("1/{CARDS}/1/picture{size}")).await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    }
    assert_eq!(creator.asked(), []);
}

#[sqlx::test(migrator = "MIGRATIONS")]
async fn the_oldest_pictures_make_room_and_are_drawn_again_if_somebody_wants_them(pool: PgPool) {
    let company = Company::start().await;
    let nfts = ["1", "2", "3"].map(|id| company.nft(CARDS, id, "a"));
    company.page("", json!({ "ownedNfts": nfts }));
    company.file("a", png(20, 20));
    let api = company.api(pool.clone()).await;
    let wallet = api.connected(1).await;
    list(&api, &wallet, "chainId=1").await;
    let load = async |id: i32| {
        let (status, ..) = picture(&api, &wallet, &format!("1/{CARDS}/{id}/picture")).await;
        assert_eq!(status, StatusCode::OK);
    };
    for id in 1..=3 {
        load(id).await;
        sqlx::query(
            "UPDATE nft_metadata SET seen_at = now() - $1 * interval '1 day' WHERE item = $1",
        )
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();
    }
    let stored = async || -> Vec<i32> {
        sqlx::query_scalar(
            "SELECT item::int FROM nft_metadata WHERE picture IS NOT NULL ORDER BY item",
        )
        .fetch_all(&pool)
        .await
        .unwrap()
    };

    rust_api::make_room(&pool, 3).await.unwrap();
    assert_eq!(stored().await, [1, 2, 3]);
    rust_api::make_room(&pool, 2).await.unwrap();
    assert_eq!(stored().await, [1, 2]);
    load(3).await;
    assert_eq!(stored().await, [1, 2, 3]);
}

#[sqlx::test(migrator = "MIGRATIONS")]
async fn an_nft_that_changes_gets_its_new_picture(pool: PgPool) {
    let company = Company::start().await;
    company.page(
        "",
        json!({ "ownedNfts": [company.nft(CARDS, "7", "before")] }),
    );
    company.page(
        "later",
        json!({ "ownedNfts": [company.nft(CARDS, "7", "after")] }),
    );
    company.file("before", png(20, 20));
    company.file("after", png(20, 10));
    let api = company.api(pool).await;
    let wallet = api.connected(1).await;
    let size = async || {
        let (_, _, file) = picture(&api, &wallet, &format!("1/{CARDS}/7/picture")).await;
        image::load_from_memory(&file).unwrap().dimensions()
    };

    list(&api, &wallet, "chainId=1").await;
    assert_eq!(size().await, (20, 20));
    list(&api, &wallet, "chainId=1&page=later").await;
    assert_eq!(size().await, (20, 10));
}

#[sqlx::test(migrator = "MIGRATIONS")]
async fn what_nobody_has_seen_for_a_month_is_forgotten(pool: PgPool) {
    let company = Company::start().await;
    let nfts = ["29", "31"].map(|id| company.nft(CARDS, id, "a"));
    company.page("", json!({ "ownedNfts": nfts }));
    let api = company.api(pool.clone()).await;
    let wallet = api.connected(1).await;
    list(&api, &wallet, "chainId=1").await;
    sqlx::query("UPDATE nft_metadata SET seen_at = now() - item::float8 * interval '1 day'")
        .execute(&pool)
        .await
        .unwrap();

    rust_api::forget(&pool).await.unwrap();

    let left: Vec<i32> = sqlx::query_scalar("SELECT item::int FROM nft_metadata")
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(left, [29]);
}

#[sqlx::test(migrator = "MIGRATIONS")]
async fn one_client_cannot_use_up_what_the_operator_pays_for(pool: PgPool) {
    let company = Company::start().await;
    company.page("", json!({ "ownedNfts": [] }));
    let api = company.api(pool).await;
    let wallet = api.connected(1).await;

    let mut last = StatusCode::OK;
    for page in 0..40 {
        (last, _) = list(&api, &wallet, &format!("chainId=1&page=p{page}")).await;
    }

    assert_eq!(last, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(company.asked().len(), 30);
}

#[sqlx::test(migrator = "MIGRATIONS")]
async fn a_long_gallery_leaves_enough_for_the_rest_of_the_wallet(pool: PgPool) {
    let company = Company::start().await;
    company.page("", json!({ "ownedNfts": [] }));
    let api = company.api(pool).await;
    let wallet = api.connected(1).await;

    let mut last = StatusCode::OK;
    for _ in 0..600 {
        (last, _, _) = picture(&api, &wallet, &format!("1/{CARDS}/1/picture")).await;
    }
    assert_eq!(last, StatusCode::NOT_FOUND);
    // More than all other questions together may be, and still they get their answers.
    assert_eq!(list(&api, &wallet, "chainId=1").await.0, StatusCode::OK);

    // But this has an end as well.
    (last, _, _) = picture(&api, &wallet, &format!("1/{CARDS}/1/picture")).await;
    assert_eq!(last, StatusCode::TOO_MANY_REQUESTS);
}
