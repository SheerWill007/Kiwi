// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Account as BaseAccount} from "@openzeppelin/contracts/account/Account.sol";
import {IEntryPoint, PackedUserOperation} from "@openzeppelin/contracts/interfaces/IERC4337.sol";
import {Vm} from "forge-std/Vm.sol";

import {Call} from "../src/Calls.sol";
import {KiwiAccount} from "../src/KiwiAccount.sol";
import {KiwiAccountFactory} from "../src/KiwiAccountFactory.sol";
import {KiwiRecoveryModule} from "../src/KiwiRecoveryModule.sol";
import {SpendingLimits} from "../src/SpendingLimits.sol";
import {WithAccount} from "./helpers/WithAccount.sol";

interface ISenderCreator {
    function createSender(bytes calldata initCode) external returns (address);
}

/// The owner acts with signatures, through the official EntryPoint.
contract KiwiAccountOperationsTest is WithAccount {
    function test_TheOwnerCanDoEverythingWithASignature() public {
        Call[] memory calls = _call(FRIEND, 50 ether, "");
        _handle(_signed(abi.encodeCall(KiwiAccount.pay, (_payment(native, FRIEND, 0.5 ether)))));
        assertEq(FRIEND.balance, 0.5 ether);

        _handle(_signed(abi.encodeCall(KiwiAccount.announce, (calls))));
        assertGt(account.announcement(account.idOf(calls)), 0);
        skip(3 days);
        _handle(_signed(abi.encodeCall(KiwiAccount.execute, (calls))));
        assertEq(FRIEND.balance, 50.5 ether);

        _handle(_signed(abi.encodeCall(KiwiAccount.announce, (calls))));
        _handle(_signed(abi.encodeCall(KiwiAccount.cancel, (account.idOf(calls)))));
        assertEq(account.announcement(account.idOf(calls)), 0);

        _handle(_signed(abi.encodeCall(KiwiAccount.lowerLimit, (native, 5))));
        assertEq(_left(native), 5);
        assertGt(BUNDLER.balance, 0);
    }

    function test_TheEntryPointDoesNotGetAroundTheWaitingTime() public {
        _handle(_signed(abi.encodeCall(KiwiAccount.setLimit, (native, 100 ether))));
        _handle(_signed(abi.encodeCall(KiwiAccount.offerOwnership, (STRANGER))));
        _handle(_signed(abi.encodeCall(KiwiAccount.pay, (_payment(native, STRANGER, 2 ether)))));
        (uint256 perDay,) = account.limitOf(native);
        assertEq(perDay, NATIVE_LIMIT);
        assertEq(STRANGER.balance, 0);
        vm.expectRevert(abi.encodeWithSelector(KiwiRecoveryModule.NotAllowed.selector, STRANGER));
        vm.prank(STRANGER);
        account.acceptOwnership();
    }

    // ------------------------------------------------------------------ signatures

    /// The one who collects operations must not be able to change anything, least of all the fees.
    function testFuzz_TheSignatureCoversEverything(uint256 part, uint128 value) public {
        PackedUserOperation memory operation =
            _signed(abi.encodeCall(KiwiAccount.pay, (_payment(native, FRIEND, 0.5 ether))));
        part = bound(part, 0, 6);
        // The first number of another row, which is free. Otherwise the number would be refused and not the signature.
        if (part == 0) operation.nonce = (uint256(value) + 1) << 64;
        else if (part == 1) operation.callData = abi.encodeCall(KiwiAccount.pay, (_payment(native, STRANGER, value)));
        else if (part == 2) operation.accountGasLimits = _pack(2_000_001, 1_000_000);
        else if (part == 3) operation.accountGasLimits = _pack(2_000_000, 1_000_001);
        else if (part == 4) operation.preVerificationGas += bound(value, 1, 1_000_000);
        else if (part == 5) operation.gasFees = _pack(1 gwei, 1 gwei + 1);
        else operation.gasFees = _pack(1 gwei + 1, 1 gwei);
        _expectFailure("AA24 signature error");
        _handle(operation);
    }

    function test_RefusesOtherSigners() public {
        PackedUserOperation memory operation = _operation(address(account), "");
        operation = _sign(operation, 0xBAD);
        _expectFailure("AA24 signature error");
        _handle(operation);
    }

    /// ERC-4337 asks for an answer here and not for a failure. Otherwise nobody can estimate the gas.
    function test_ABrokenSignatureIsAnAnswerAndNoFailure() public {
        PackedUserOperation memory operation = _signed("");
        bytes[5] memory signatures =
            [bytes(""), hex"01", new bytes(64), new bytes(65), abi.encodePacked(operation.signature, hex"00")];
        for (uint256 i = 0; i < signatures.length; ++i) {
            operation.signature = signatures[i];
            _expectFailure("AA24 signature error");
            _handle(operation);
        }
    }

    function test_AnOperationWorksOnce() public {
        PackedUserOperation memory operation =
            _signed(abi.encodeCall(KiwiAccount.pay, (_payment(native, FRIEND, 0.1 ether))));
        _handle(operation);
        _expectFailure("AA25 invalid account nonce");
        _handle(operation);
        assertEq(FRIEND.balance, 0.1 ether);
    }

    function test_AnOperationIsForOneNetwork() public {
        PackedUserOperation memory operation = _signed("");
        vm.chainId(10);
        _expectFailure("AA24 signature error");
        _handle(operation);
    }

    function test_AnOperationIsForOneAccount() public {
        KiwiAccount second = _create(_setup(), "second");
        _fund(second);
        PackedUserOperation memory operation = _signed("");
        operation.sender = address(second);
        _expectFailure("AA24 signature error");
        _handle(operation);
    }

    function test_TheOldOwnerCannotSignAnyMore() public {
        PackedUserOperation memory operation = _signed("");
        _executeLater(_toItself(abi.encodeCall(KiwiAccount.offerOwnership, (NEXT))));
        vm.prank(NEXT);
        account.acceptOwnership();
        _expectFailure("AA24 signature error");
        _handle(operation);
        _handle(_sign(_operation(address(account), ""), NEXT_KEY));
    }

    function test_OnlyTheEntryPointGetsMoneyForFees() public {
        PackedUserOperation memory operation = _signed("");
        bytes32 hash = _hashOf(operation);
        address[2] memory others = [STRANGER, OWNER];
        for (uint256 i = 0; i < others.length; ++i) {
            vm.expectRevert(abi.encodeWithSelector(BaseAccount.AccountUnauthorized.selector, others[i]));
            vm.prank(others[i]);
            account.validateUserOp(operation, hash, 1);
        }
    }

    // ------------------------------------------------------------------ fees

    /// Whoever has the key can choose the price of the gas, and collect the fee themself. Without a limit for fees, one
    /// operation would empty the account.
    function test_AThiefCannotEmptyTheAccountThroughFees() public {
        PackedUserOperation memory operation = _operation(address(account), "");
        operation.gasFees = _pack(10_000 gwei, 10_000 gwei);
        operation = _sign(operation, OWNER_KEY);
        _expectFeesOverLimit(uint256(3_100_000) * 10_000 gwei, FEE_LIMIT);
        _handle(operation);
        assertEq(address(account).balance, 100 ether);
    }

    /// A thief sends one operation after the other, at any price and any time.
    function testFuzz_FeesNeverTakeMoreThanTheirLimit(uint256[10] memory prices, uint256[10] memory pauses) public {
        uint256 start = vm.getBlockTimestamp();
        // Longer than a day before the first one, so that the limit is certainly full.
        skip(bound(pauses[0], 0, 100 days));
        start = vm.getBlockTimestamp();
        for (uint256 i = 0; i < prices.length; ++i) {
            if (i > 0) skip(bound(pauses[i], 0, 1 days));
            uint128 price = uint128(bound(prices[i], 1, 4 gwei));
            // Every second one fails while it runs. The fee is gone all the same.
            bytes memory data = i % 2 == 0
                ? abi.encodeCall(KiwiAccount.pay, (_payment(native, STRANGER, 2 ether)))
                : abi.encodeCall(KiwiAccount.lowerLimit, (native, uint104(1 ether - i)));
            PackedUserOperation memory operation = _operation(address(account), data);
            operation.gasFees = _pack(price, price);
            _tryToHandle(_sign(operation, OWNER_KEY));

            uint256 gone = 100 ether - address(account).balance;
            assertLe(gone, FEE_LIMIT + uint256(FEE_LIMIT) * (vm.getBlockTimestamp() - start) / 1 days);
        }
    }

    function test_AfterALongPauseTheLimitForFeesIsNotThereTwice() public {
        skip(100 days);
        PackedUserOperation memory operation =
            _operation(address(account), abi.encodeCall(KiwiAccount.lowerLimit, (native, 9)));
        // Exactly the whole limit: 2.5 million units of gas for 4 gwei each.
        operation.accountGasLimits = _pack(1_500_000, 900_000);
        operation.gasFees = _pack(0, 4 gwei);
        _handle(_sign(operation, OWNER_KEY));
        assertEq(address(account).balance, 100 ether - FEE_LIMIT);
        assertEq(_left(fees), 0);

        // The rest of what was paid is a deposit now. After that, there is nothing left for today.
        uint256 deposit = ENTRY_POINT.balanceOf(address(account));
        vm.prank(address(account));
        ENTRY_POINT.withdrawTo(payable(STRANGER), deposit);
        operation = _signed(abi.encodeCall(KiwiAccount.lowerLimit, (native, 5)));
        _expectFeesOverLimit(0.0031 ether, 0);
        _handle(operation);

        // Half of it has flowed back after half a day, but the check of an operation cannot look at the clock.
        skip(12 hours);
        assertEq(_left(fees), FEE_LIMIT / 2);
        _expectFeesOverLimit(0.0031 ether, 0);
        _handle(operation);
        // The owner can always call the account directly. After that, operations work again.
        vm.prank(OWNER);
        account.lowerLimit(native, 6);
        _handle(operation);
        assertEq(_left(native), 5);
    }

    function test_AnOperationThatFailsCostsItsFeeAsWell() public {
        _handle(_signed(abi.encodeCall(KiwiAccount.pay, (_payment(native, STRANGER, 2 ether)))));
        assertEq(STRANGER.balance, 0);
        assertEq(address(account).balance, 100 ether - 0.0031 ether);
        assertEq(_left(fees), FEE_LIMIT - 0.0031 ether);
        // What flows back counts from the next call on, and never more than the limit.
        skip(2 days);
        assertEq(_left(fees), FEE_LIMIT - 0.0031 ether);
        vm.prank(OWNER);
        account.lowerLimit(native, 6);
        skip(2 days);
        assertEq(_left(fees), FEE_LIMIT);
    }

    /// The owner notices something, and lowers the limit. A thief must not be able to use what was left of the old one.
    function test_ALowerLimitForFeesCountsAtOnce() public {
        vm.prank(OWNER);
        account.lowerLimit(fees, 0.002 ether);
        assertEq(_left(fees), 0.002 ether);
        PackedUserOperation memory operation = _signed("");
        _expectFeesOverLimit(0.0031 ether, 0.002 ether);
        _handle(operation);
        vm.prank(OWNER);
        account.lowerLimit(fees, 0);
        _expectFeesOverLimit(0.0031 ether, 0);
        _handle(operation);
    }

    function test_SeveralOperationsInOneBundleCountTogether() public {
        PackedUserOperation[] memory operations = new PackedUserOperation[](3);
        for (uint256 i = 0; i < 3; ++i) {
            operations[i] = _operation(address(account), "");
            operations[i].nonce = i;
            operations[i].gasFees = _pack(0, 1.5 gwei);
            operations[i] = _sign(operations[i], OWNER_KEY);
        }
        // Each takes 0.00465 ether. Two fit into the limit, and three do not.
        vm.expectRevert(
            abi.encodeWithSelector(
                IEntryPoint.FailedOpWithRevert.selector,
                2,
                "AA23 reverted",
                abi.encodeWithSelector(SpendingLimits.OverLimit.selector, fees, 0.01395 ether, FEE_LIMIT)
            )
        );
        _handle(operations);

        assembly ("memory-safe") {
            mstore(operations, 2)
        }
        _handle(operations);
        assertEq(address(account).balance, 100 ether - 0.0093 ether);
        assertEq(_left(fees), 0.0007 ether);
    }

    function test_WithADepositTheAccountPaysNothing() public {
        ENTRY_POINT.depositTo{value: 1 ether}(address(account));
        _handle(_signed(""));
        assertEq(_left(fees), FEE_LIMIT);
        assertEq(address(account).balance, 100 ether);
    }

    // ------------------------------------------------------------------ rules of bundlers (ERC-7562)

    function test_CreatingAnAccountFollowsTheRulesOfBundlers() public {
        KiwiAccount.Setup memory setup = _setup();
        address created = factory.addressOf(setup, "new");
        bytes memory initCode =
            abi.encodePacked(factory, abi.encodeCall(KiwiAccountFactory.createAccount, (setup, "new")));
        ISenderCreator creator = ISenderCreator(factory.SENDER_CREATOR());
        vm.startDebugTraceRecording();
        vm.prank(address(ENTRY_POINT));
        address answer = creator.createSender(initCode);
        _checkRules(vm.stopAndReturnDebugTraceRecording(), created, 1);
        assertEq(answer, created);
    }

    function test_CheckingAnOperationFollowsTheRulesOfBundlers() public {
        PackedUserOperation memory operation = _signed("");
        bytes32 hash = _hashOf(operation);
        vm.startDebugTraceRecording();
        vm.prank(address(ENTRY_POINT));
        uint256 answer = account.validateUserOp(operation, hash, 1);
        _checkRules(vm.stopAndReturnDebugTraceRecording(), address(account), 0);
        assertEq(answer, 0);
    }

    function _checkRules(Vm.DebugStep[] memory steps, address sender, uint256 creations) private view {
        uint256 created = 0;
        uint256 stored = 0;
        bool isInside = false;
        for (uint256 i = 0; i < steps.length; ++i) {
            uint8 code = steps[i].opcode;
            // The rules are for the account and what it calls. The EntryPoint may do what it wants, and so may this test.
            if (steps[i].contractAddr == address(ENTRY_POINT) || steps[i].contractAddr == address(this)) continue;
            isInside = true;

            // ORIGIN, GASPRICE, BLOCKHASH, COINBASE, TIMESTAMP, NUMBER, PREVRANDAO, GASLIMIT, BALANCE, SELFBALANCE,
            // BASEFEE, BLOBHASH, BLOBBASEFEE, CREATE, INVALID, SELFDESTRUCT
            bool isForbidden = code == 0x32 || code == 0x3a || (code >= 0x40 && code <= 0x45) || code == 0x31
                || (code >= 0x47 && code <= 0x4a) || code == 0xf0 || code == 0xfe || code == 0xff;
            assertFalse(isForbidden, string.concat("forbidden: ", vm.toString(bytes32(uint256(code)))));

            if (code == 0x5a) {
                // GAS, only for the next call.
                uint8 next = steps[i + 1].opcode;
                assertTrue(next == 0xf1 || next == 0xf4 || next == 0xfa, "GAS without a call");
            } else if (code == 0x54 || code == 0x55 || code == 0x5c || code == 0x5d) {
                // Only the account's own storage.
                assertEq(steps[i].contractAddr, sender, "storage of somebody else");
                ++stored;
            } else if (code == 0xf5) {
                ++created;
            } else if (code == 0xf1 && steps[i].stack[2] != 0) {
                assertEq(address(uint160(steps[i].stack[1])), address(ENTRY_POINT), "money to somebody else");
            }
        }
        assertTrue(isInside);
        assertGt(stored, 0);
        assertEq(created, creations);
    }

    // ------------------------------------------------------------------ helpers

    function _signed(bytes memory callData) private view returns (PackedUserOperation memory) {
        return _sign(_operation(address(account), callData), OWNER_KEY);
    }

    function _tryToHandle(PackedUserOperation memory operation) private {
        PackedUserOperation[] memory operations = new PackedUserOperation[](1);
        operations[0] = operation;
        vm.prank(BUNDLER, BUNDLER);
        try ENTRY_POINT.handleOps(operations, BUNDLER) {} catch {}
    }

    function _expectFailure(string memory reason) private {
        vm.expectRevert(abi.encodeWithSelector(IEntryPoint.FailedOp.selector, 0, reason));
    }

    function _expectFeesOverLimit(uint256 amount, uint256 left) private {
        vm.expectRevert(
            abi.encodeWithSelector(
                IEntryPoint.FailedOpWithRevert.selector,
                0,
                "AA23 reverted",
                abi.encodeWithSelector(SpendingLimits.OverLimit.selector, fees, amount, left)
            )
        );
    }
}
