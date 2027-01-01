// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Script} from "forge-std/Script.sol";
import {console} from "forge-std/console.sol";

import {KiwiAccountFactory} from "../src/KiwiAccountFactory.sol";
import {KiwiMultisig} from "../src/KiwiMultisig.sol";
import {KiwiTokenRegistry} from "../src/KiwiTokenRegistry.sol";

/// @title Puts the contracts on Sepolia, and on no other network
/// @notice Nobody has audited the contracts. Anything else needs an independent audit first. See `contracts/README.md`.
///
/// The addresses depend only on the code and the settings. So running it again finds what is there already.
contract DeploySepolia is Script {
    uint256 public constant SEPOLIA = 11_155_111;

    bytes32 public constant SALT = "kiwi-wallet/1";

    error OnlyForSepolia(uint256 chainId);

    struct Result {
        KiwiAccountFactory factory;
        /// Zero without `KIWI_MULTISIG_MEMBERS`.
        KiwiMultisig multisig;
        KiwiTokenRegistry registry;
    }

    /// Reads the settings from the environment. Without any, whoever sends the transactions looks after the registry.
    function run() external returns (Result memory) {
        address[] memory nobody = new address[](0);
        address[] memory members = vm.envOr("KIWI_MULTISIG_MEMBERS", ",", nobody);
        uint256 threshold = vm.envOr("KIWI_MULTISIG_THRESHOLD", members.length / 2 + 1);
        address[] memory curators = vm.envOr("KIWI_REGISTRY_CURATORS", ",", nobody);
        address admin = vm.envOr("KIWI_REGISTRY_ADMIN", address(0));
        return deploy(members, threshold, admin, curators);
    }

    /// @param members of the multisig, or nobody if there should be none
    /// @param admin of the registry. If this is zero, it is the multisig, or else the sender
    /// @param curators of the registry. If there is nobody, it is the sender
    function deploy(address[] memory members, uint256 threshold, address admin, address[] memory curators)
        public
        returns (Result memory result)
    {
        if (block.chainid != SEPOLIA) revert OnlyForSepolia(block.chainid);

        result.factory = KiwiAccountFactory(_deploy(type(KiwiAccountFactory).creationCode));
        console.log("KiwiAccountFactory", address(result.factory));
        console.log("KiwiAccount (code) ", address(result.factory.IMPLEMENTATION()));

        if (members.length > 0) {
            bytes memory settings = abi.encode(members, threshold);
            result.multisig =
                KiwiMultisig(payable(_deploy(abi.encodePacked(type(KiwiMultisig).creationCode, settings))));
            console.log("KiwiMultisig       ", address(result.multisig));
        }

        if (admin == address(0)) admin = members.length > 0 ? address(result.multisig) : msg.sender;
        if (curators.length == 0) {
            curators = new address[](1);
            curators[0] = msg.sender;
        }
        bytes memory registrySettings = abi.encode(admin, curators);
        result.registry =
            KiwiTokenRegistry(_deploy(abi.encodePacked(type(KiwiTokenRegistry).creationCode, registrySettings)));
        console.log("KiwiTokenRegistry  ", address(result.registry));
        console.log("  looked after by  ", admin);
    }

    /// @dev Through the deterministic deployer, which is at the same address on every network.
    function _deploy(bytes memory code) private returns (address created) {
        created = vm.computeCreate2Address(SALT, keccak256(code), CREATE2_FACTORY);
        if (created.code.length > 0) return created;
        vm.broadcast(msg.sender);
        (bool success,) = CREATE2_FACTORY.call(abi.encodePacked(SALT, code));
        require(success && created.code.length > 0, "The contract could not be created");
    }
}
