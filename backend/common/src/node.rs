use std::time::{Duration, Instant};

use alloy_primitives::U64;
use reqwest::{Client, StatusCode, Url, redirect::Policy};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use tokio::sync::Mutex;

use crate::networks::Network;

const TIMEOUT: Duration = Duration::from_secs(10);
/// A server with a problem is left alone for a while.
const REST: Duration = Duration::from_secs(30);
/// Even a server that once was right can be moved to another network.
const TRUST: Duration = Duration::from_mins(1);
/// Far more than any answer that Kiwi asks for. Without a limit, a server could fill the memory.
const MAX_ANSWER: usize = 10_000_000;

/// Asks the nodes of one network. The second one is only asked if the first one fails.
///
/// Whoever runs a node can answer anything, so an answer that cannot be right counts as none. This follows the same
/// rules as the wallet itself, see `docs/decisions/0010-default-servers.md`.
pub struct Node {
    chain_id: i64,
    servers: Vec<Server>,
    client: Client,
}

struct Server {
    address: Url,
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    checked_at: Option<Instant>,
    rests_until: Option<Instant>,
}

/// What was wrong with a server.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Problem {
    /// It did not answer in time.
    Silent,
    /// It wants fewer questions.
    Limit,
    /// It said no to this question. Others may still work.
    Refused,
    /// Its answer makes no sense.
    Nonsense,
    /// It is on another network.
    Chain,
}

/// The message names the hosts and not the whole addresses, because those can contain keys.
#[derive(Debug, thiserror::Error)]
#[error("no node of chain {chain_id} gave a useful answer: {problems:?}")]
pub struct NodeError {
    pub chain_id: i64,
    pub problems: Vec<(String, Problem)>,
}

#[derive(Deserialize)]
struct Reply {
    id: u64,
    #[serde(default, deserialize_with = "even_if_null")]
    result: Option<Value>,
    #[serde(default)]
    error: Option<Value>,
}

/// "No such transaction" is an answer too, and different from no answer.
fn even_if_null<'de, D: serde::Deserializer<'de>>(value: D) -> Result<Option<Value>, D::Error> {
    Value::deserialize(value).map(Some)
}

impl Node {
    /// # Errors
    ///
    /// If an address of the network is no address, or if this computer cannot make encrypted connections.
    pub fn new(network: &Network) -> Result<Self, reqwest::Error> {
        let client = Client::builder()
            .timeout(TIMEOUT)
            // The operator chose this node. It cannot pass the question on to another one.
            .redirect(Policy::none())
            .build()?;
        let servers = network
            .servers
            .iter()
            .filter_map(|address| Url::parse(address).ok())
            .map(|address| Server {
                address,
                state: Mutex::default(),
            })
            .collect();
        Ok(Self {
            chain_id: network.chain_id,
            servers,
            client,
        })
    }

    #[must_use]
    pub const fn chain_id(&self) -> i64 {
        self.chain_id
    }

    /// Asks one question. The type decides which answers make sense.
    ///
    /// # Errors
    ///
    /// If no server gives an answer of that type.
    pub async fn ask<T: DeserializeOwned>(
        &self,
        method: &str,
        params: impl Serialize,
    ) -> Result<T, NodeError> {
        self.ask_until(method, params, |answer| {
            T::deserialize(answer.map_err(|_| Problem::Refused)?).map_err(|_| Problem::Nonsense)
        })
        .await
    }

    /// Passes a question on for somebody who understands the answer. That includes a node that says no, and why.
    ///
    /// # Errors
    ///
    /// If no server answers.
    pub async fn forward(
        &self,
        method: &str,
        params: impl Serialize,
    ) -> Result<Result<Value, Value>, NodeError> {
        self.ask_until(method, params, Ok).await
    }

    async fn ask_until<T>(
        &self,
        method: &str,
        params: impl Serialize,
        read: impl Fn(Result<Value, Value>) -> Result<T, Problem>,
    ) -> Result<T, NodeError> {
        let question = json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params });
        let mut problems = Vec::new();
        for server in self.in_order().await {
            match self.ask_server(server, &question).await.and_then(&read) {
                Ok(answer) => return Ok(answer),
                Err(problem) => {
                    if problem != Problem::Refused {
                        server.state.lock().await.rests_until = Some(Instant::now() + REST);
                    }
                    let host = server.address.host_str().unwrap_or_default().to_owned();
                    problems.push((host, problem));
                }
            }
        }
        Err(NodeError {
            chain_id: self.chain_id,
            problems,
        })
    }

    /// Servers that rest come last. They are still better than none.
    async fn in_order(&self) -> Vec<&Server> {
        let now = Instant::now();
        let (mut ready, mut resting) = (Vec::new(), Vec::new());
        for server in &self.servers {
            let rests = server
                .state
                .lock()
                .await
                .rests_until
                .is_some_and(|until| until > now);
            if rests { &mut resting } else { &mut ready }.push(server);
        }
        ready.append(&mut resting);
        ready
    }

    /// What the server says: a result, or an error of its own.
    async fn ask_server(
        &self,
        server: &Server,
        question: &Value,
    ) -> Result<Result<Value, Value>, Problem> {
        let checked_at = server.state.lock().await.checked_at;
        if checked_at.is_none_or(|at| at.elapsed() > TRUST) {
            let whoami =
                json!({ "jsonrpc": "2.0", "id": 1, "method": "eth_chainId", "params": [] });
            let answer = self
                .post(&server.address, &whoami)
                .await?
                .map_err(|_| Problem::Refused)?;
            let chain_id = U64::deserialize(answer).map_err(|_| Problem::Nonsense)?;
            if i64::try_from(chain_id.to::<u64>()) != Ok(self.chain_id) {
                return Err(Problem::Chain);
            }
            server.state.lock().await.checked_at = Some(Instant::now());
        }
        self.post(&server.address, question).await
    }

    async fn post(&self, address: &Url, question: &Value) -> Result<Result<Value, Value>, Problem> {
        let request = self.client.post(address.clone()).json(question);
        let mut response = request.send().await.map_err(|_| Problem::Silent)?;
        if response.status() == StatusCode::TOO_MANY_REQUESTS {
            return Err(Problem::Limit);
        }
        let mut body = Vec::new();
        while let Some(part) = response.chunk().await.map_err(|_| Problem::Silent)? {
            if body.len() + part.len() > MAX_ANSWER {
                return Err(Problem::Nonsense);
            }
            body.extend_from_slice(&part);
        }
        let reply: Reply = serde_json::from_slice(&body).map_err(|_| Problem::Nonsense)?;
        if reply.id != 1 {
            return Err(Problem::Nonsense);
        }
        match reply.error.filter(|error| !error.is_null()) {
            Some(error) => Ok(Err(error)),
            None => reply.result.map(Ok).ok_or(Problem::Nonsense),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex as Recorded};

    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

    use super::*;

    /// A server on this computer that answers every method the same way, and notes what it was asked.
    async fn server(
        answer: impl Fn(&str) -> String + Send + Sync + 'static,
    ) -> (String, Arc<Recorded<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}/a-secret-key", listener.local_addr().unwrap());
        let asked = Arc::new(Recorded::new(Vec::new()));
        let (noted, answer) = (Arc::clone(&asked), Arc::new(answer));
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let (noted, answer) = (Arc::clone(&noted), Arc::clone(&answer));
                tokio::spawn(async move {
                    let mut request = vec![0; 65536];
                    let length = socket.read(&mut request).await.unwrap_or(0);
                    let text = String::from_utf8_lossy(&request[..length]).into_owned();
                    let method = text
                        .split("\"method\":\"")
                        .nth(1)
                        .and_then(|rest| rest.split('"').next());
                    let method = method.unwrap_or_default().to_owned();
                    let body = answer(&method);
                    noted.lock().unwrap().push(method);
                    let head = "HTTP/1.1 200 OK\r\nconnection: close\r\ncontent-length: ";
                    let _ = socket
                        .write_all(format!("{head}{}\r\n\r\n{body}", body.len()).as_bytes())
                        .await;
                });
            }
        });
        (address, asked)
    }

    fn reply(result: &str) -> String {
        format!(r#"{{"jsonrpc":"2.0","id":1,"result":{result}}}"#)
    }

    /// A node on chain 100 whose latest block is given.
    fn on_chain_100(block: &'static str) -> impl Fn(&str) -> String + Send + Sync + 'static {
        move |method| {
            if method == "eth_chainId" {
                reply(r#""0x64""#)
            } else {
                block.to_owned()
            }
        }
    }

    fn node(servers: Vec<String>) -> Node {
        Node::new(&Network {
            chain_id: 100,
            name: "Test".to_owned(),
            symbol: "TEST".to_owned(),
            servers,
            is_test: true,
            tokens: Vec::new(),
        })
        .unwrap()
    }

    #[tokio::test]
    async fn checks_the_network_first_and_uses_one_server() {
        let (first, asked_first) = server(on_chain_100(r#"{"id":1,"result":"0x10"}"#)).await;
        let (second, asked_second) = server(on_chain_100(r#"{"id":1,"result":"0x11"}"#)).await;
        let node = node(vec![first, second]);

        for _ in 0..2 {
            let block: U64 = node.ask("eth_blockNumber", json!([])).await.unwrap();
            assert_eq!(block, U64::from(16));
        }

        assert_eq!(
            *asked_first.lock().unwrap(),
            ["eth_chainId", "eth_blockNumber", "eth_blockNumber"]
        );
        assert!(asked_second.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn asks_the_next_one_if_an_answer_makes_no_sense() {
        let nonsense = [
            "",
            "<!doctype html>",
            "null",
            r#"{"id":2,"result":"0x10"}"#,
            r#"{"id":1}"#,
            r#"{"id":1,"result":"latest"}"#,
            r#"{"id":1,"error":{"code":-32000,"message":"no"}}"#,
        ];
        for answer in nonsense {
            let (bad, _) = server(on_chain_100(answer)).await;
            let (good, _) = server(on_chain_100(r#"{"id":1,"result":"0x11"}"#)).await;

            let block: U64 = node(vec![bad, good])
                .ask("eth_blockNumber", json!([]))
                .await
                .unwrap();

            assert_eq!(block, U64::from(17), "after {answer}");
        }
    }

    #[tokio::test]
    async fn never_asks_a_server_on_another_network_and_never_names_its_address() {
        let (other, asked) = server(|_| reply(r#""0x1""#)).await;

        let error = node(vec![other])
            .ask::<U64>("eth_blockNumber", json!([]))
            .await
            .unwrap_err();

        assert_eq!(*asked.lock().unwrap(), ["eth_chainId"]);
        assert_eq!(error.problems, [("127.0.0.1".to_owned(), Problem::Chain)]);
        assert!(!error.to_string().contains("secret"));
    }

    #[tokio::test]
    async fn is_not_sent_to_another_server() {
        let (other, asked) = server(on_chain_100(r#"{"id":1,"result":"0x10"}"#)).await;
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let first = format!("http://{}/", listener.local_addr().unwrap());
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let _ = socket.read(&mut [0; 4096]).await;
                let answer = format!(
                    "HTTP/1.1 307 Over there\r\nlocation: {other}\r\nconnection: close\r\ncontent-length: 0\r\n\r\n"
                );
                let _ = socket.write_all(answer.as_bytes()).await;
            }
        });

        let answer = node(vec![first])
            .ask::<U64>("eth_blockNumber", json!([]))
            .await;

        assert!(answer.is_err());
        assert!(asked.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn stops_an_answer_that_never_ends() {
        let endless = "0".repeat(MAX_ANSWER + 1);
        let (bad, _) = server(move |method| {
            if method == "eth_chainId" {
                reply(r#""0x64""#)
            } else {
                endless.clone()
            }
        })
        .await;

        let error = node(vec![bad])
            .ask::<U64>("eth_blockNumber", json!([]))
            .await
            .unwrap_err();

        assert_eq!(error.problems[0].1, Problem::Nonsense);
    }

    #[tokio::test]
    async fn passes_on_why_a_node_says_no() {
        let (node_with_reason, _) = server(on_chain_100(
            r#"{"id":1,"error":{"code":3,"message":"execution reverted"}}"#,
        ))
        .await;

        let answer = node(vec![node_with_reason])
            .forward("eth_call", json!([]))
            .await
            .unwrap();

        assert_eq!(
            answer,
            Err(json!({ "code": 3, "message": "execution reverted" }))
        );
    }

    #[tokio::test]
    async fn knows_no_answer_from_the_answer_nothing() {
        let (honest, _) = server(on_chain_100(r#"{"id":1,"result":null}"#)).await;

        let receipt: Option<Value> = node(vec![honest])
            .ask("eth_getTransactionReceipt", json!(["0x"]))
            .await
            .unwrap();

        assert_eq!(receipt, None);
    }
}
