// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {IEntryPoint, PackedUserOperation} from "@openzeppelin/contracts/interfaces/IERC4337.sol";

import {Call} from "../src/Calls.sol";
import {KiwiAccount} from "../src/KiwiAccount.sol";
import {KiwiRecoveryModule} from "../src/KiwiRecoveryModule.sol";
import {WithAccount} from "./helpers/WithAccount.sol";

contract KiwiRecoveryModuleTest is WithAccount {
    address private immutable OTHER = makeAddr("other new owner");

    // ------------------------------------------------------------------ a lost key

    function test_TwoOfThreeGuardiansGiveTheAccountANewOwner() public {
        vm.expectEmit(address(account));
        emit KiwiRecoveryModule.RecoverySupported(ANNA, NEXT);
        _support(ANNA, NEXT);
        _expectRecovery(address(0), 0, false);
        (address supported, uint256 castAt) = account.voteOf(ANNA);
        assertEq(supported, NEXT);
        assertEq(castAt, vm.getBlockTimestamp());

        uint256 readyAt = vm.getBlockTimestamp() + 1 hours + 7 days;
        skip(1 hours);
        vm.expectEmit(address(account));
        emit KiwiRecoveryModule.RecoverySupported(BEN, NEXT);
        vm.expectEmit(address(account));
        emit KiwiRecoveryModule.RecoveryStarted(NEXT, readyAt);
        _support(BEN, NEXT);
        _expectRecovery(NEXT, readyAt, false);

        vm.warp(readyAt - 1);
        vm.expectRevert(abi.encodeWithSelector(KiwiRecoveryModule.TooEarly.selector, readyAt));
        _finish(NEXT);
        assertEq(account.owner(), OWNER);

        vm.warp(readyAt);
        vm.expectEmit(address(account));
        emit KiwiRecoveryModule.RecoveryFinished(NEXT);
        vm.expectEmit(address(account));
        emit KiwiAccount.OwnerChanged(OWNER, NEXT);
        _finish(NEXT);

        assertEq(account.owner(), NEXT);
        _expectRecovery(address(0), 0, false);
        (supported,) = account.voteOf(ANNA);
        assertEq(supported, address(0));
        // The guardians and the limits are still the same.
        assertTrue(account.isGuardian(ANNA));
        vm.prank(NEXT);
        account.pay(_payment(native, FRIEND, 1 ether));
    }

    function test_OnlyTheNewOwnerCanFinish() public {
        _support(ANNA, NEXT);
        _support(BEN, NEXT);
        skip(7 days);
        address[4] memory others = [STRANGER, OWNER, ANNA, address(0)];
        for (uint256 i = 0; i < others.length; ++i) {
            vm.expectRevert(abi.encodeWithSelector(KiwiRecoveryModule.NotAllowed.selector, others[i]));
            _finish(others[i]);
        }
    }

    function test_NobodyCanFinishWhatHasNotStarted() public {
        _support(ANNA, NEXT);
        skip(30 days);
        vm.expectRevert(abi.encodeWithSelector(KiwiRecoveryModule.NotAllowed.selector, NEXT));
        _finish(NEXT);
    }

    function test_OnlyGuardiansHaveAVote() public {
        address[3] memory others = [STRANGER, OWNER, NEXT];
        for (uint256 i = 0; i < others.length; ++i) {
            vm.expectRevert(abi.encodeWithSelector(KiwiRecoveryModule.NotAllowed.selector, others[i]));
            _support(others[i], NEXT);
            vm.expectRevert(abi.encodeWithSelector(KiwiRecoveryModule.NoSupport.selector, others[i]));
            vm.prank(others[i]);
            account.withdrawSupport();
        }
    }

    function test_RefusesNewOwnersThatMakeNoSense() public {
        address[4] memory owners = [address(0), address(account), OWNER, BEN];
        for (uint256 i = 0; i < owners.length; ++i) {
            vm.expectRevert(abi.encodeWithSelector(KiwiRecoveryModule.BadOwner.selector, owners[i]));
            _support(ANNA, owners[i]);
        }
    }

    function test_VotesForDifferentAddressesDoNotCountTogether() public {
        _support(ANNA, NEXT);
        _support(BEN, OTHER);
        _expectRecovery(address(0), 0, false);
        // One guardian has one vote, whatever they do.
        _support(ANNA, NEXT);
        _support(ANNA, NEXT);
        _expectRecovery(address(0), 0, false);
        _support(CARA, OTHER);
        _expectRecovery(OTHER, vm.getBlockTimestamp() + 7 days, false);
    }

    // ------------------------------------------------------------------ guardians who want to steal

    function test_TheOwnerCancelsARecovery() public {
        _support(ANNA, STRANGER);
        _support(BEN, STRANGER);
        skip(7 days);
        vm.expectEmit(address(account));
        emit KiwiRecoveryModule.RecoveryStopped(STRANGER);
        vm.prank(OWNER);
        account.cancelRecovery();
        _expectRecovery(address(0), 0, false);
        vm.expectRevert(abi.encodeWithSelector(KiwiRecoveryModule.NotAllowed.selector, STRANGER));
        _finish(STRANGER);

        // They can start again, but they have to wait again, too. In the meantime the owner replaces them.
        vm.prank(OWNER);
        account.announce(_toItself(abi.encodeCall(KiwiRecoveryModule.setGuardians, (_list(CARA, FRIEND), 2))));
        _support(ANNA, STRANGER);
        _expectRecovery(STRANGER, vm.getBlockTimestamp() + 7 days, false);
        skip(3 days);
        vm.expectEmit(address(account));
        emit KiwiRecoveryModule.RecoveryStopped(STRANGER);
        vm.expectEmit(address(account));
        emit KiwiRecoveryModule.GuardiansChanged(_list(CARA, FRIEND), 2);
        vm.prank(OWNER);
        account.execute(_toItself(abi.encodeCall(KiwiRecoveryModule.setGuardians, (_list(CARA, FRIEND), 2))));
        _expectRecovery(address(0), 0, false);
        assertFalse(account.isGuardian(ANNA));
        vm.expectRevert(abi.encodeWithSelector(KiwiRecoveryModule.NotAllowed.selector, ANNA));
        _support(ANNA, STRANGER);
    }

    function test_OnlyTheOwnerCanCancel() public {
        _support(ANNA, NEXT);
        _support(BEN, NEXT);
        address[4] memory others = [STRANGER, ANNA, NEXT, address(account)];
        for (uint256 i = 0; i < others.length; ++i) {
            vm.expectRevert(abi.encodeWithSelector(KiwiRecoveryModule.NotAllowed.selector, others[i]));
            vm.prank(others[i]);
            account.cancelRecovery();
        }
    }

    function test_ThereMustBeARecoveryToCancel() public {
        _support(ANNA, NEXT);
        vm.expectRevert(KiwiRecoveryModule.NoRecovery.selector);
        vm.prank(OWNER);
        account.cancelRecovery();
    }

    /// Two of three guardians can neither stop payments nor keep the owner from replacing them.
    function test_ARecoveryThatCanBeCancelledStopsNothing() public {
        _support(ANNA, STRANGER);
        _support(BEN, STRANGER);
        _pay(native, FRIEND, 1);
        _handle(_sign(_operation(address(account), ""), OWNER_KEY));
        _executeLater(_call(FRIEND, 1, ""));
        assertEq(FRIEND.balance, 2);
    }

    // ------------------------------------------------------------------ a stolen key

    function test_AThiefGetsNoMoreThanTheLimits() public {
        // The thief takes what they can get at once, and announces the rest.
        Call[] memory everything = new Call[](3);
        everything[0] = Call(STRANGER, 99 ether, "");
        everything[1] = Call(address(token), 0, abi.encodeCall(token.transfer, (STRANGER, 9_900e18)));
        everything[2] = Call(address(account), 0, abi.encodeCall(KiwiAccount.offerOwnership, (STRANGER)));
        vm.startPrank(OWNER);
        account.pay(_payment(native, STRANGER, 1 ether));
        account.pay(_payment(address(token), STRANGER, 100e18));
        account.announce(everything);
        vm.stopPrank();

        // Two guardians notice it after a day. The thief cancels.
        skip(1 days);
        _support(ANNA, NEXT);
        _support(BEN, NEXT);
        vm.prank(OWNER);
        account.cancelRecovery();

        // But the third one joins them. Now it is final, and the thief can do nothing any more.
        skip(1 days);
        uint256 readyAt = vm.getBlockTimestamp() + 7 days;
        vm.expectEmit(address(account));
        emit KiwiRecoveryModule.RecoveryStarted(NEXT, readyAt);
        vm.expectEmit(address(account));
        emit KiwiRecoveryModule.RecoveryFinalityChanged(NEXT, true);
        _support(CARA, NEXT);
        _expectRecovery(NEXT, readyAt, true);
        skip(2 days);
        vm.startPrank(OWNER);
        vm.expectRevert(KiwiRecoveryModule.RecoveryIsFinal.selector);
        account.cancelRecovery();
        vm.expectRevert(KiwiAccount.Frozen.selector);
        account.pay(_payment(native, STRANGER, 1));
        vm.expectRevert(KiwiAccount.Frozen.selector);
        account.execute(everything);
        vm.stopPrank();
        // Not even through fees.
        PackedUserOperation memory operation = _sign(_operation(address(account), ""), OWNER_KEY);
        vm.expectRevert(
            abi.encodeWithSelector(
                IEntryPoint.FailedOpWithRevert.selector,
                0,
                "AA23 reverted",
                abi.encodeWithSelector(KiwiAccount.Frozen.selector)
            )
        );
        _handle(operation);

        vm.warp(readyAt);
        _finish(NEXT);
        vm.expectRevert(abi.encodeWithSelector(KiwiRecoveryModule.NotAllowed.selector, OWNER));
        vm.prank(OWNER);
        account.execute(everything);
        assertEq(STRANGER.balance, 1 ether);
        assertEq(token.balanceOf(STRANGER), 100e18);
        assertEq(address(account).balance, 99 ether);
    }

    function test_AThiefCannotAcceptAnOfferDuringAFinalRecovery() public {
        _executeLater(_toItself(abi.encodeCall(KiwiAccount.offerOwnership, (STRANGER))));
        _supportAll(NEXT);
        vm.expectRevert(KiwiAccount.Frozen.selector);
        vm.prank(STRANGER);
        account.acceptOwnership();

        // The offer ends with the recovery, although it would have lasted longer.
        skip(7 days);
        _finish(NEXT);
        vm.expectRevert(abi.encodeWithSelector(KiwiRecoveryModule.NotAllowed.selector, STRANGER));
        vm.prank(STRANGER);
        account.acceptOwnership();
        assertEq(account.owner(), NEXT);
    }

    // ------------------------------------------------------------------ guardians change their minds

    function test_AGuardianCanStillChangeTheirMind() public {
        _supportAll(NEXT);
        uint256 readyAt = vm.getBlockTimestamp() + 7 days;
        _expectRecovery(NEXT, readyAt, true);

        // Without the third one it can be cancelled again.
        vm.expectEmit(address(account));
        emit KiwiRecoveryModule.SupportWithdrawn(CARA);
        vm.expectEmit(address(account));
        emit KiwiRecoveryModule.RecoveryFinalityChanged(NEXT, false);
        vm.prank(CARA);
        account.withdrawSupport();
        _expectRecovery(NEXT, readyAt, false);
        _pay(native, FRIEND, 1);

        // Without the second one, it is over.
        vm.expectEmit(address(account));
        emit KiwiRecoveryModule.RecoveryStopped(NEXT);
        vm.prank(BEN);
        account.withdrawSupport();
        _expectRecovery(address(0), 0, false);
        skip(7 days);
        vm.expectRevert(abi.encodeWithSelector(KiwiRecoveryModule.NotAllowed.selector, NEXT));
        _finish(NEXT);

        vm.expectRevert(abi.encodeWithSelector(KiwiRecoveryModule.NoSupport.selector, BEN));
        vm.prank(BEN);
        account.withdrawSupport();
    }

    /// The first address was wrong, for example mistyped.
    function test_GuardiansCanAgreeOnAnotherAddress() public {
        _supportAll(OTHER);
        skip(1 days);
        _support(ANNA, NEXT);
        _expectRecovery(OTHER, vm.getBlockTimestamp() + 6 days, false);
        _support(BEN, NEXT);
        // The other one has ended, and this one starts from the beginning.
        _expectRecovery(NEXT, vm.getBlockTimestamp() + 7 days, false);
        _support(CARA, NEXT);
        _expectRecovery(NEXT, vm.getBlockTimestamp() + 7 days, true);
        skip(7 days);
        vm.expectRevert(abi.encodeWithSelector(KiwiRecoveryModule.NotAllowed.selector, OTHER));
        _finish(OTHER);
        _finish(NEXT);
        assertEq(account.owner(), NEXT);
    }

    function test_AThirdVoteDoesNotStartTheWaitingTimeAgain() public {
        _support(ANNA, NEXT);
        _support(BEN, NEXT);
        uint256 readyAt = vm.getBlockTimestamp() + 7 days;
        skip(6 days);
        _support(CARA, NEXT);
        _expectRecovery(NEXT, readyAt, true);
    }

    // ------------------------------------------------------------------ what is forgotten

    function test_AnOldVoteDoesNotCount() public {
        _support(ANNA, NEXT);
        uint256 start = vm.getBlockTimestamp();
        uint256 snapshot = vm.snapshotState();

        vm.warp(start + 30 days + 1);
        _support(BEN, NEXT);
        _expectRecovery(address(0), 0, false);

        vm.revertToState(snapshot);
        vm.warp(start + 30 days);
        _support(BEN, NEXT);
        _expectRecovery(NEXT, start + 37 days, false);
    }

    /// The owner has cancelled a recovery long ago. A third vote must not make it final now.
    function test_OldVotesDoNotMakeARecoveryFinal() public {
        _support(ANNA, STRANGER);
        _support(BEN, STRANGER);
        vm.prank(OWNER);
        account.cancelRecovery();
        skip(31 days);
        _support(CARA, STRANGER);
        _expectRecovery(address(0), 0, false);
        _support(ANNA, STRANGER);
        _expectRecovery(STRANGER, vm.getBlockTimestamp() + 7 days, false);
    }

    function test_AVoteThatHasStartedARecoveryStaysValidForIt() public {
        uint256 start = vm.getBlockTimestamp();
        _support(ANNA, NEXT);
        vm.warp(start + 29 days);
        _support(BEN, NEXT);
        vm.warp(start + 33 days);
        _support(CARA, NEXT);
        _expectRecovery(NEXT, start + 36 days, true);
        // Saying it again changes nothing.
        _support(CARA, NEXT);
        _expectRecovery(NEXT, start + 36 days, true);
    }

    function test_ARecoveryThatNobodyFinishesEnds() public {
        _support(ANNA, NEXT);
        _support(BEN, NEXT);
        uint256 endsAt = vm.getBlockTimestamp() + 7 days + 30 days;
        vm.warp(endsAt + 1);
        vm.expectRevert(abi.encodeWithSelector(KiwiRecoveryModule.TooLate.selector, endsAt));
        _finish(NEXT);
        vm.warp(endsAt);
        _finish(NEXT);
        assertEq(account.owner(), NEXT);
    }

    /// The new owner was too late. The owner has lost the key, so only the guardians can start again.
    function test_AfterThatTheGuardiansCanStartAgain() public {
        _supportAll(NEXT);
        uint256 endsAt = vm.getBlockTimestamp() + 7 days + 30 days;
        vm.warp(endsAt);
        _support(ANNA, NEXT);
        _expectRecovery(NEXT, endsAt - 30 days, true);

        vm.warp(endsAt + 1);
        vm.expectEmit(address(account));
        emit KiwiRecoveryModule.RecoveryStopped(NEXT);
        _support(BEN, NEXT);
        // This one starts from the beginning, with new votes. Anna's vote is a second old.
        _expectRecovery(NEXT, endsAt + 1 + 7 days, false);
        skip(7 days);
        _finish(NEXT);
        assertEq(account.owner(), NEXT);
    }

    /// All guardians have agreed, but the new owner never came. The account must not be frozen for ever.
    function test_AFinalRecoveryThatNobodyFinishesCanBeCancelled() public {
        _supportAll(NEXT);
        uint256 endsAt = vm.getBlockTimestamp() + 7 days + 30 days;
        vm.warp(endsAt);
        vm.startPrank(OWNER);
        vm.expectRevert(KiwiRecoveryModule.RecoveryIsFinal.selector);
        account.cancelRecovery();
        vm.warp(endsAt + 1);
        vm.expectRevert(KiwiAccount.Frozen.selector);
        account.pay(_payment(native, FRIEND, 1));
        account.cancelRecovery();
        account.pay(_payment(native, FRIEND, 1));
        assertEq(FRIEND.balance, 1);
    }

    // ------------------------------------------------------------------ choice of guardians

    /// Whoever wants the last word asks for all guardians.
    function test_IfAllHaveToAgreeTheOwnerCanAlwaysCancel() public {
        address[][3] memory lists = [_list(ANNA), _list(ANNA, BEN), _list(ANNA, BEN, CARA)];
        for (uint256 i = 0; i < lists.length; ++i) {
            KiwiAccount.Setup memory setup = _setup();
            setup.guardians = lists[i];
            setup.threshold = lists[i].length;
            account = _create(setup, 0);
            _fund(account);
            for (uint256 j = 0; j < lists[i].length; ++j) {
                _expectRecovery(address(0), 0, false);
                _support(lists[i][j], NEXT);
            }
            _expectRecovery(NEXT, vm.getBlockTimestamp() + 7 days, false);
            _pay(native, FRIEND, 1);
            vm.prank(OWNER);
            account.cancelRecovery();
        }
    }

    function testFuzz_MoreThanHalfOfTheGuardiansHaveToAgree(uint256 count, uint256 threshold) public {
        count = bound(count, 0, 12);
        threshold = bound(threshold, 0, 14);
        KiwiAccount.Setup memory setup = _setup();
        setup.guardians = new address[](count);
        for (uint256 i = 0; i < count; ++i) {
            setup.guardians[i] = address(uint160(1000 + i));
        }
        setup.threshold = threshold;
        bool isPossible =
            count == 0 ? threshold == 0 : count <= 10 && threshold <= count && threshold > count - threshold;
        address creator = factory.SENDER_CREATOR();
        if (!isPossible) {
            vm.expectRevert(abi.encodeWithSelector(KiwiRecoveryModule.BadThreshold.selector, count, threshold));
        }
        vm.prank(creator);
        account = KiwiAccount(payable(factory.createAccount(setup, 0)));
        if (!isPossible) return;

        (address[] memory list, uint256 needed) = account.guardians();
        assertEq(list, setup.guardians);
        assertEq(needed, threshold);
        // Exactly the threshold starts a recovery, and exactly all make it final.
        for (uint256 i = 0; i < count; ++i) {
            _support(setup.guardians[i], NEXT);
            uint256 votes = i + 1;
            _expectRecovery(
                votes >= threshold ? NEXT : address(0),
                votes >= threshold ? vm.getBlockTimestamp() + 7 days : 0,
                votes == count && count > threshold
            );
        }
    }

    function test_RefusesGuardiansThatMakeNoSense() public {
        address[4] memory guardians = [address(0), address(account), OWNER, BEN];
        for (uint256 i = 0; i < guardians.length; ++i) {
            Call[] memory calls =
                _toItself(abi.encodeCall(KiwiRecoveryModule.setGuardians, (_list(ANNA, BEN, guardians[i]), 2)));
            vm.startPrank(OWNER);
            account.announce(calls);
            skip(3 days);
            vm.expectRevert(abi.encodeWithSelector(KiwiRecoveryModule.BadGuardian.selector, guardians[i]));
            account.execute(calls);
            vm.stopPrank();
        }
        // Nothing has changed.
        (address[] memory list, uint256 threshold) = account.guardians();
        assertEq(list, _list(ANNA, BEN, CARA));
        assertEq(threshold, 2);
    }

    function test_NewGuardiansStartWithoutVotes() public {
        _support(ANNA, STRANGER);
        _executeLater(_toItself(abi.encodeCall(KiwiRecoveryModule.setGuardians, (_list(BEN, ANNA), 2))));
        (address supported,) = account.voteOf(ANNA);
        assertEq(supported, address(0));
        _support(BEN, STRANGER);
        _expectRecovery(address(0), 0, false);
    }

    function test_AnAccountCanGiveUpItsGuardians() public {
        _executeLater(_toItself(abi.encodeCall(KiwiRecoveryModule.setGuardians, (_list(), 0))));
        (address[] memory list, uint256 threshold) = account.guardians();
        assertEq(list.length, 0);
        assertEq(threshold, 0);
        assertFalse(account.isGuardian(ANNA));
        assertFalse(account.isGuardian(address(0)));
        vm.expectRevert(abi.encodeWithSelector(KiwiRecoveryModule.NotAllowed.selector, ANNA));
        _support(ANNA, NEXT);
    }

    function _finish(address person) private {
        vm.prank(person);
        account.finishRecovery();
    }

    function _expectRecovery(address newOwner, uint256 readyAt, bool isFinal) private view {
        (address foundOwner, uint256 foundReadyAt, bool foundIsFinal) = account.recovery();
        assertEq(foundOwner, newOwner);
        assertEq(foundReadyAt, readyAt);
        assertEq(foundIsFinal, isFinal);
    }
}
