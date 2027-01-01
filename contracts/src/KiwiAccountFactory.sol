// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Clones} from "@openzeppelin/contracts/proxy/Clones.sol";
import {Errors} from "@openzeppelin/contracts/utils/Errors.sol";

import {KiwiAccount} from "./KiwiAccount.sol";

/// @dev Every EntryPoint since version 0.8 has this, but OpenZeppelin's interface leaves it out.
interface ISenderCreatorOf {
    function senderCreator() external view returns (address);
}

/// @title Creates accounts at addresses that are known before
/// @notice The address depends on the whole setup. So nobody can create an account with other guardians or limits at an
/// address that already holds money. It also means that whoever wants to create the account later needs the same setup.
contract KiwiAccountFactory {
    KiwiAccount public immutable IMPLEMENTATION;

    address public immutable SENDER_CREATOR;

    event AccountCreated(address indexed account, address indexed owner);

    error NotAllowed(address caller);

    /// @dev Fails on a network without the official EntryPoint.
    constructor() {
        IMPLEMENTATION = new KiwiAccount();
        SENDER_CREATOR = ISenderCreatorOf(address(IMPLEMENTATION.entryPoint())).senderCreator();
    }

    /// @notice Creates an account as part of its first operation. ERC-4337 demands that nobody else can call this.
    /// @return account also if it exists already
    function createAccount(KiwiAccount.Setup calldata setup, bytes32 salt) external returns (address account) {
        if (msg.sender != SENDER_CREATOR) revert NotAllowed(msg.sender);
        account = addressOf(setup, salt);
        if (account.code.length == 0) {
            emit AccountCreated(account, setup.owner);
            _copy(address(IMPLEMENTATION), _saltOf(setup, salt));
            KiwiAccount(payable(account)).initialize(setup);
        }
    }

    function addressOf(KiwiAccount.Setup calldata setup, bytes32 salt) public view returns (address) {
        return Clones.predictDeterministicAddress(address(IMPLEMENTATION), _saltOf(setup, salt));
    }

    /// @dev Creates the smallest possible proxy (ERC-1167), as `Clones.cloneDeterministic` does. But that one looks at its
    /// own balance first. Bundlers do not allow this to a factory, so they would refuse to create any account.
    function _copy(address implementation, bytes32 salt) private {
        bytes memory code = abi.encodePacked(
            hex"3d602d80600a3d3981f3363d3d373d3d3d363d73", implementation, hex"5af43d82803e903d91602b57fd5bf3"
        );
        address created;
        assembly ("memory-safe") {
            created := create2(0, add(code, 0x20), mload(code), salt)
        }
        if (created == address(0)) revert Errors.FailedDeployment();
    }

    function _saltOf(KiwiAccount.Setup calldata setup, bytes32 salt) private pure returns (bytes32) {
        return keccak256(abi.encode(setup, salt));
    }
}
