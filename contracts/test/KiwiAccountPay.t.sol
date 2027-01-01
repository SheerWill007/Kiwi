// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";

import {KiwiAccount} from "../src/KiwiAccount.sol";
import {KiwiRecoveryModule} from "../src/KiwiRecoveryModule.sol";
import {SpendingLimits} from "../src/SpendingLimits.sol";
import {Greedy, Refuser} from "./helpers/Others.sol";
import {
    FeeInsideToken,
    FeeOnTopToken,
    OddToken,
    OldNft,
    RoundingToken,
    TalkingToken,
    TestToken
} from "./helpers/Tokens.sol";
import {WithAccount} from "./helpers/WithAccount.sol";

contract KiwiAccountPayTest is WithAccount {
    function test_PaysAtOnceWithinTheLimits() public {
        KiwiAccount.Payment[] memory payments = new KiwiAccount.Payment[](2);
        payments[0] = KiwiAccount.Payment(native, FRIEND, 0.3 ether);
        payments[1] = KiwiAccount.Payment(address(token), FRIEND, 40e18);

        vm.expectEmit(address(account));
        emit KiwiAccount.Paid(native, FRIEND, 0.3 ether);
        vm.expectEmit(address(account));
        emit KiwiAccount.Paid(address(token), FRIEND, 40e18);
        vm.prank(OWNER);
        account.pay(payments);

        assertEq(FRIEND.balance, 0.3 ether);
        assertEq(token.balanceOf(FRIEND), 40e18);
        assertEq(_left(native), 0.7 ether);
        assertEq(_left(address(token)), 60e18);
    }

    function test_RefusesMoreThanTheLimit() public {
        _expectOverLimit(native, 1 ether + 1, 1 ether);
        _pay(native, FRIEND, 1 ether + 1);
        _expectOverLimit(address(token), type(uint256).max, TOKEN_LIMIT);
        _pay(address(token), FRIEND, type(uint256).max);
    }

    function test_SeveralPaymentsCountTogether() public {
        KiwiAccount.Payment[] memory payments = new KiwiAccount.Payment[](2);
        payments[0] = KiwiAccount.Payment(native, FRIEND, 0.6 ether);
        payments[1] = KiwiAccount.Payment(native, STRANGER, 0.6 ether);
        _expectOverLimit(native, 0.6 ether, 0.4 ether);
        vm.prank(OWNER);
        account.pay(payments);
        // Not even the first one has happened.
        assertEq(FRIEND.balance, 0);
        assertEq(_left(native), 1 ether);
    }

    function test_TheLimitFillsUpAgainWithinADay() public {
        _pay(native, FRIEND, 1 ether);
        assertEq(_left(native), 0);
        skip(6 hours);
        assertEq(_left(native), 0.25 ether);
        _expectOverLimit(native, 0.25 ether + 1, 0.25 ether);
        _pay(native, FRIEND, 0.25 ether + 1);
        _pay(native, FRIEND, 0.25 ether);
        assertEq(_left(native), 0);
        // It never gets fuller than full.
        skip(30 days);
        assertEq(_left(native), 1 ether);
    }

    /// Whatever somebody with the key tries: between two moments, never more leaves than the limit plus what has flowed
    /// back since. The account also never refuses what the limit allows.
    function testFuzz_NeverMoreThanTheLimitAllows(uint256[12] memory amounts, uint256[12] memory pauses) public {
        uint256 start = vm.getBlockTimestamp();
        uint256 total = 0;
        for (uint256 i = 0; i < amounts.length; ++i) {
            skip(bound(pauses[i], 0, 1 days));
            uint256 amount = bound(amounts[i], 1, uint256(TOKEN_LIMIT) * 11 / 10);
            uint256 left = _left(address(token));
            if (amount > left) _expectOverLimit(address(token), amount, left);
            else total += amount;
            _pay(address(token), FRIEND, amount);

            assertEq(token.balanceOf(FRIEND), total);
            uint256 flowedBack = uint256(TOKEN_LIMIT) * (vm.getBlockTimestamp() - start) / 1 days;
            assertLe(total, TOKEN_LIMIT + flowedBack);
        }
    }

    function test_WhatHasNoLimitCannotLeaveAtOnce() public {
        TestToken other = new TestToken();
        other.mint(address(account), 5);
        _expectOverLimit(address(other), 1, 0);
        _pay(address(other), STRANGER, 1);
    }

    /// The `transfer` of some old NFTs looks like that of a token, and takes the number of the item. So number 0 must
    /// not pass as "nothing".
    function test_OldNftsCannotLeaveAtOnce() public {
        OldNft nft = new OldNft();
        nft.mint(address(account), 0);
        nft.mint(address(account), 5);
        vm.expectRevert(KiwiAccount.NothingToPay.selector);
        _pay(address(nft), STRANGER, 0);
        _expectOverLimit(address(nft), 5, 0);
        _pay(address(nft), STRANGER, 5);
        assertEq(nft.balanceOf(address(account)), 2);
    }

    function test_TheLimitForFeesIsNotForPayments() public {
        vm.expectRevert(bytes(""));
        _pay(fees, STRANGER, 1);
        assertEq(_left(fees), FEE_LIMIT);
    }

    function test_RefusesRecipientsThatMakeNoSense() public {
        address[3] memory recipients = [address(0), address(account), address(token)];
        for (uint256 i = 0; i < recipients.length; ++i) {
            vm.expectRevert(abi.encodeWithSelector(KiwiAccount.BadRecipient.selector, recipients[i]));
            _pay(address(token), recipients[i], 1);
        }
    }

    function test_OnlyTheOwnerCanPay() public {
        address[3] memory others = [STRANGER, ANNA, address(account)];
        for (uint256 i = 0; i < others.length; ++i) {
            vm.startPrank(others[i]);
            vm.expectRevert(abi.encodeWithSelector(KiwiRecoveryModule.NotAllowed.selector, others[i]));
            account.pay(_payment(native, others[i], 1));
            vm.expectRevert(abi.encodeWithSelector(KiwiRecoveryModule.NotAllowed.selector, others[i]));
            account.lowerLimit(native, 0);
            vm.stopPrank();
        }
    }

    function test_ThePaymentFailsIfTheRecipientRefusesIt() public {
        address refuser = address(new Refuser());
        vm.expectRevert(Refuser.NoThanks.selector);
        _pay(native, refuser, 1);
        assertEq(_left(native), 1 ether);
    }

    // ------------------------------------------------------------------ odd tokens

    function test_WorksWithATokenThatReturnsNothing() public {
        OddToken odd = new OddToken(false);
        odd.mint(address(account), 100);
        _createWithLimitFor(address(odd));
        odd.mint(address(account), 100);
        _pay(address(odd), FRIEND, 60);
        assertEq(odd.balanceOf(FRIEND), 60);
    }

    function test_FailsIfTheTokenSaysThatItFailed() public {
        OddToken odd = new OddToken(true);
        _createWithLimitFor(address(odd));
        odd.mint(address(account), 100);
        vm.expectRevert(abi.encodeWithSelector(SafeERC20.SafeERC20FailedOperation.selector, address(odd)));
        _pay(address(odd), FRIEND, 60);
        assertEq(_left(address(odd)), TOKEN_LIMIT);
    }

    function test_RefusesATokenThatTakesMoreThanTheLimitCounts() public {
        FeeOnTopToken greedy = new FeeOnTopToken();
        _createWithLimitFor(address(greedy));
        greedy.mint(address(account), 1000e18);
        vm.expectRevert(abi.encodeWithSelector(KiwiAccount.TookTooMuch.selector, address(greedy)));
        _pay(address(greedy), FRIEND, 100e18);
    }

    function test_WorksWithATokenThatGivesTheRecipientLess() public {
        FeeInsideToken taxed = new FeeInsideToken();
        _createWithLimitFor(address(taxed));
        taxed.mint(address(account), 1000e18);
        _pay(address(taxed), FRIEND, 100e18);
        assertEq(taxed.balanceOf(FRIEND), 99e18);
        assertEq(taxed.balanceOf(address(account)), 900e18);
    }

    function test_WorksWithATokenThatRoundsDown() public {
        RoundingToken shares = new RoundingToken();
        _createWithLimitFor(address(shares));
        shares.mint(address(account), 1000);
        _pay(address(shares), FRIEND, 100);
        assertEq(shares.balanceOf(FRIEND), 99);
        // The limit counts what was asked for.
        assertEq(_left(address(shares)), TOKEN_LIMIT - 100);
    }

    function test_FailsIfThereIsNoToken() public {
        _createWithLimitFor(STRANGER);
        vm.expectRevert(bytes(""));
        _pay(STRANGER, FRIEND, 1);
    }

    // ------------------------------------------------------------------ calls in between

    function test_TheRecipientCannotGetMoreInBetween() public {
        TalkingToken talking = new TalkingToken();
        Greedy greedy = new Greedy();
        KiwiAccount.Setup memory setup = _setup();
        setup.owner = address(greedy);
        setup.limits[1].asset = address(talking);
        account = _create(setup, 0);
        vm.deal(address(account), 1 ether);
        talking.mint(address(account), 100e18);

        // The owner is a contract that asks for more as soon as money arrives.
        address[2] memory assets = [native, address(talking)];
        for (uint256 i = 0; i < assets.length; ++i) {
            uint256 snapshot = vm.snapshotState();
            bytes memory more = abi.encodeCall(KiwiAccount.pay, (_payment(assets[i], address(greedy), 10)));
            greedy.plan(address(account), more);
            greedy.act(address(account), more);
            assertTrue(greedy.hasTried());
            assertEq(
                greedy.answer(), abi.encodeWithSelector(ReentrancyGuardTransient.ReentrancyGuardReentrantCall.selector)
            );
            assertEq(address(greedy).balance + talking.balanceOf(address(greedy)), 10);
            vm.revertToState(snapshot);
        }
    }

    // ------------------------------------------------------------------ lower limits

    function test_LowersALimitAtOnce() public {
        _pay(native, FRIEND, 0.3 ether);
        vm.expectEmit(address(account));
        emit SpendingLimits.LimitChanged(native, 0.8 ether);
        vm.prank(OWNER);
        account.lowerLimit(native, 0.8 ether);
        // What was left is still less than the new limit.
        assertEq(_left(native), 0.7 ether);

        vm.prank(OWNER);
        account.lowerLimit(native, 0.2 ether);
        assertEq(_left(native), 0.2 ether);
        skip(30 days);
        assertEq(_left(native), 0.2 ether);

        vm.prank(OWNER);
        account.lowerLimit(native, 0);
        _expectOverLimit(native, 1, 0);
        _pay(native, FRIEND, 1);
    }

    function test_CannotRaiseALimitAtOnce() public {
        uint104[3] memory values = [NATIVE_LIMIT, NATIVE_LIMIT + 1, type(uint104).max];
        for (uint256 i = 0; i < values.length; ++i) {
            vm.expectRevert(abi.encodeWithSelector(KiwiAccount.NotLower.selector, NATIVE_LIMIT));
            vm.prank(OWNER);
            account.lowerLimit(native, values[i]);
        }
        vm.expectRevert(abi.encodeWithSelector(KiwiAccount.NotLower.selector, 0));
        vm.prank(OWNER);
        account.lowerLimit(STRANGER, 1);
    }

    function _createWithLimitFor(address asset) private {
        KiwiAccount.Setup memory setup = _setup();
        setup.limits[1].asset = asset;
        account = _create(setup, 0);
    }

    function _expectOverLimit(address asset, uint256 amount, uint256 left) private {
        vm.expectRevert(abi.encodeWithSelector(SpendingLimits.OverLimit.selector, asset, amount, left));
    }
}
