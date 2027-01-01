// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {IListener} from "./Tokens.sol";

/// Some app on the blockchain.
contract App {
    uint256 public number;
    uint256 public received;
    address public caller;

    error AppSaysNo(uint256 number);

    function set(uint256 newNumber) external payable {
        number = newNumber;
        received += msg.value;
        caller = msg.sender;
    }

    function fail(uint256 reason) external pure {
        revert AppSaysNo(reason);
    }
}

/// Does not take money.
contract Refuser {
    error NoThanks();

    receive() external payable {
        revert NoThanks();
    }
}

/// Belongs to somebody who gets money from an account and then tries to get more, before the payment is over.
contract Greedy is IListener {
    address private _target;
    bytes private _data;
    bool public hasTried;
    bytes public answer;

    function plan(address target, bytes calldata data) external {
        (_target, _data) = (target, data);
    }

    receive() external payable {
        _try();
    }

    function onTokens() external {
        _try();
    }

    /// Lets the contract act as an owner, a guardian or a member.
    function act(address target, bytes calldata data) external returns (bytes memory) {
        (bool success, bytes memory result) = target.call(data);
        if (!success) {
            assembly ("memory-safe") {
                revert(add(result, 32), mload(result))
            }
        }
        return result;
    }

    function _try() private {
        if (_target == address(0) || hasTried) return;
        hasTried = true;
        (, answer) = _target.call(_data);
    }
}
