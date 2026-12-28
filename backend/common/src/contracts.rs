use alloy_primitives::{Address, Bytes, address};
use alloy_sol_types::{SolCall, sol};
use serde_json::json;

use crate::node::{Node, NodeError};

sol! {
    interface Erc20 {
        event Transfer(address indexed from, address indexed to, uint256 value);
        event Approval(address indexed owner, address indexed spender, uint256 value);
        function balanceOf(address account) external view returns (uint256);
        function allowance(address owner, address spender) external view returns (uint256);
    }

    interface Multicall3 {
        struct Call3 {
            address target;
            bool allowFailure;
            bytes callData;
        }
        struct Outcome {
            bool success;
            bytes returnData;
        }
        function aggregate3(Call3[] calldata calls) external payable returns (Outcome[] memory returnData);
        function getEthBalance(address account) external view returns (uint256 balance);
    }

    /// The part of a Chainlink price feed that Kiwi reads.
    interface PriceFeed {
        function latestRoundData() external view returns (
            uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound
        );
    }
}

/// Answers many questions at once. It has the same address on every network that Kiwi knows.
pub const MULTICALL: Address = address!("cA11bde05977b3631167028862bE2a173976CA11");

/// More would make a single request very large.
const MOST: usize = 500;

/// A question to a contract, which changes nothing.
pub struct Question {
    pub to: Address,
    pub data: Vec<u8>,
}

impl Question {
    #[must_use]
    pub fn new(to: Address, call: &impl SolCall) -> Self {
        Self {
            to,
            data: call.abi_encode(),
        }
    }
}

/// Asks many contracts in as few requests as possible. What a contract does not answer is `None`.
///
/// # Errors
///
/// If no node answers.
pub async fn read_many(
    node: &Node,
    questions: Vec<Question>,
    block: Option<u64>,
) -> Result<Vec<Option<Bytes>>, NodeError> {
    let block = block.map_or_else(|| "latest".to_owned(), |number| format!("{number:#x}"));
    let mut answers = Vec::with_capacity(questions.len());
    let mut questions = questions.into_iter().peekable();
    while questions.peek().is_some() {
        let calls: Vec<_> = questions
            .by_ref()
            .take(MOST)
            .map(|Question { to, data }| Multicall3::Call3 {
                target: to,
                allowFailure: true,
                callData: data.into(),
            })
            .collect();
        let expected = calls.len();
        let data = Bytes::from(Multicall3::aggregate3Call { calls }.abi_encode());
        let answer: Bytes = node
            .ask(
                "eth_call",
                json!([{ "to": MULTICALL, "data": data }, block]),
            )
            .await?;
        let mut found = Multicall3::aggregate3Call::abi_decode_returns(&answer).unwrap_or_default();
        // An address without a contract answers with nothing.
        found.resize_with(expected, || Multicall3::Outcome {
            success: false,
            returnData: Bytes::new(),
        });
        answers.extend(
            found
                .into_iter()
                .map(|one| Some(one.returnData).filter(|data| one.success && !data.is_empty())),
        );
    }
    Ok(answers)
}

/// Reads one answer. An answer of the wrong kind counts as none.
#[must_use]
pub fn read<C: SolCall>(answer: Option<&Bytes>) -> Option<C::Return> {
    C::abi_decode_returns(answer?).ok()
}
