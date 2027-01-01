// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {ERC4337Utils, IEntryPointExtra} from "@openzeppelin/contracts/account/utils/ERC4337Utils.sol";
import {IEntryPoint, PackedUserOperation} from "@openzeppelin/contracts/interfaces/IERC4337.sol";
import {Test} from "forge-std/Test.sol";

/// @notice Tests against the official EntryPoint, byte for byte. Its address is a hash of its code.
abstract contract WithEntryPoint is Test {
    IEntryPoint internal constant ENTRY_POINT = ERC4337Utils.ENTRYPOINT_V09;

    /// Collects operations and gets the fees. The EntryPoint only accepts an ordinary address.
    address payable internal immutable BUNDLER = payable(makeAddr("bundler"));

    /// @dev The code of the deterministic deployer, which is the same on every network.
    bytes private constant DEPLOYER_CODE =
        hex"7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3";

    constructor() {
        // A test can consist of several contracts that need it.
        if (address(ENTRY_POINT).code.length > 0) return;
        vm.etch(CREATE2_FACTORY, DEPLOYER_CODE);
        string memory file = vm.readFile("test/official/entry-point-v0.9.json");
        (bool isCreated,) = CREATE2_FACTORY.call(vm.parseJsonBytes(file, ".input"));
        require(isCreated && address(ENTRY_POINT).code.length > 0, "This is not the official EntryPoint");
    }

    /// @dev An operation with plenty of gas at a price of 1 gwei. That makes 0.0031 ether at most.
    function _operation(address sender, bytes memory callData) internal view returns (PackedUserOperation memory) {
        return PackedUserOperation({
            sender: sender,
            nonce: ENTRY_POINT.getNonce(sender, 0),
            initCode: "",
            callData: callData,
            accountGasLimits: _pack(2_000_000, 1_000_000),
            preVerificationGas: 100_000,
            gasFees: _pack(1 gwei, 1 gwei),
            paymasterAndData: "",
            signature: ""
        });
    }

    function _sign(PackedUserOperation memory operation, uint256 key)
        internal
        view
        returns (PackedUserOperation memory)
    {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, _hashOf(operation));
        operation.signature = abi.encodePacked(r, s, v);
        return operation;
    }

    function _hashOf(PackedUserOperation memory operation) internal view returns (bytes32) {
        return IEntryPointExtra(address(ENTRY_POINT)).getUserOpHash(operation);
    }

    function _handle(PackedUserOperation memory operation) internal {
        PackedUserOperation[] memory operations = new PackedUserOperation[](1);
        operations[0] = operation;
        _handle(operations);
    }

    function _handle(PackedUserOperation[] memory operations) internal {
        vm.prank(BUNDLER, BUNDLER);
        ENTRY_POINT.handleOps(operations, BUNDLER);
    }

    function _pack(uint128 first, uint128 second) internal pure returns (bytes32) {
        return bytes32(abi.encodePacked(first, second));
    }
}
