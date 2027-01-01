// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Address} from "@openzeppelin/contracts/utils/Address.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";

import {Call} from "../src/Calls.sol";
import {KiwiAccount} from "../src/KiwiAccount.sol";
import {KiwiRecoveryModule} from "../src/KiwiRecoveryModule.sol";
import {SpendingLimits} from "../src/SpendingLimits.sol";
import {App, Greedy} from "./helpers/Others.sol";
import {TestItems, TestNft} from "./helpers/Tokens.sol";
import {WithAccount} from "./helpers/WithAccount.sol";

contract KiwiAccountAnnounceTest is WithAccount {
    function test_ALargePaymentWaitsThreeDays() public {
        Call[] memory calls = _call(FRIEND, 50 ether, "");
        bytes32 id = account.idOf(calls);
        uint256 readyAt = vm.getBlockTimestamp() + 3 days;

        vm.startPrank(OWNER);
        vm.expectRevert(abi.encodeWithSelector(KiwiAccount.NotAnnounced.selector, id));
        account.execute(calls);

        vm.expectEmit(address(account));
        emit KiwiAccount.Announced(id, calls, readyAt);
        assertEq(account.announce(calls), id);
        assertEq(account.announcement(id), readyAt);

        vm.warp(readyAt - 1);
        vm.expectRevert(abi.encodeWithSelector(KiwiRecoveryModule.TooEarly.selector, readyAt));
        account.execute(calls);

        vm.warp(readyAt);
        vm.expectEmit(address(account));
        emit KiwiAccount.Executed(id);
        account.execute(calls);
        assertEq(FRIEND.balance, 50 ether);
        // The limit has nothing to do with it.
        assertEq(_left(native), 1 ether);

        // It works once.
        vm.expectRevert(abi.encodeWithSelector(KiwiAccount.NotAnnounced.selector, id));
        account.execute(calls);
    }

    function test_AForgottenAnnouncementEnds() public {
        Call[] memory calls = _call(FRIEND, 50 ether, "");
        vm.startPrank(OWNER);
        account.announce(calls);
        uint256 endsAt = vm.getBlockTimestamp() + 3 days + 14 days;

        vm.warp(endsAt + 1);
        vm.expectRevert(abi.encodeWithSelector(KiwiRecoveryModule.TooLate.selector, endsAt));
        account.execute(calls);

        vm.warp(endsAt);
        account.execute(calls);
        assertEq(FRIEND.balance, 50 ether);
    }

    function test_AnnouncingAgainStartsTheWaitingTimeAgain() public {
        Call[] memory calls = _call(FRIEND, 50 ether, "");
        vm.startPrank(OWNER);
        account.announce(calls);
        skip(2 days);
        account.announce(calls);
        skip(1 days);
        vm.expectRevert(abi.encodeWithSelector(KiwiRecoveryModule.TooEarly.selector, vm.getBlockTimestamp() + 2 days));
        account.execute(calls);
    }

    function test_TheOwnerCanStopAnAnnouncement() public {
        Call[] memory calls = _call(STRANGER, 50 ether, "");
        vm.startPrank(OWNER);
        bytes32 id = account.announce(calls);
        vm.expectEmit(address(account));
        emit KiwiAccount.Cancelled(id);
        account.cancel(id);
        assertEq(account.announcement(id), 0);
        skip(3 days);
        vm.expectRevert(abi.encodeWithSelector(KiwiAccount.NotAnnounced.selector, id));
        account.execute(calls);
        vm.expectRevert(abi.encodeWithSelector(KiwiAccount.NotAnnounced.selector, id));
        account.cancel(id);
    }

    function test_TheOwnerCanStopEverythingAtOnce() public {
        Call[] memory first = _call(STRANGER, 50 ether, "");
        Call[] memory second = _call(STRANGER, 49 ether, "");
        vm.startPrank(OWNER);
        account.announce(first);
        account.announce(second);
        vm.expectEmit(address(account));
        emit KiwiAccount.AllCancelled();
        account.cancelAll();
        skip(3 days);
        vm.expectRevert(abi.encodeWithSelector(KiwiAccount.NotAnnounced.selector, account.idOf(first)));
        account.execute(first);
        vm.expectRevert(abi.encodeWithSelector(KiwiAccount.NotAnnounced.selector, account.idOf(second)));
        account.execute(second);
        // New announcements work as before.
        account.announce(first);
        skip(3 days);
        account.execute(first);
        assertEq(STRANGER.balance, 50 ether);
    }

    function test_OnlyTheOwnerCanAnnounceExecuteAndCancel() public {
        Call[] memory calls = _call(STRANGER, 50 ether, "");
        vm.prank(OWNER);
        bytes32 id = account.announce(calls);
        skip(3 days);

        address[3] memory others = [STRANGER, ANNA, address(account)];
        for (uint256 i = 0; i < others.length; ++i) {
            bytes memory refusal = abi.encodeWithSelector(KiwiRecoveryModule.NotAllowed.selector, others[i]);
            vm.startPrank(others[i]);
            vm.expectRevert(refusal);
            account.announce(calls);
            vm.expectRevert(refusal);
            account.execute(calls);
            vm.expectRevert(refusal);
            account.cancel(id);
            vm.expectRevert(refusal);
            account.cancelAll();
            vm.stopPrank();
        }
    }

    function testFuzz_OnlyExactlyWhatWasAnnounced(address target, uint256 value, bytes memory data) public {
        Call[] memory announced = _call(FRIEND, 1 ether, hex"01");
        vm.assume(target != FRIEND || value != 1 ether || keccak256(data) != keccak256(hex"01"));
        vm.startPrank(OWNER);
        account.announce(announced);
        skip(3 days);

        Call[] memory other = _call(target, value, data);
        vm.expectRevert(abi.encodeWithSelector(KiwiAccount.NotAnnounced.selector, account.idOf(other)));
        account.execute(other);
        // Neither more calls nor fewer.
        Call[] memory more = new Call[](2);
        (more[0], more[1]) = (announced[0], other[0]);
        vm.expectRevert(abi.encodeWithSelector(KiwiAccount.NotAnnounced.selector, account.idOf(more)));
        account.execute(more);
        vm.expectRevert(abi.encodeWithSelector(KiwiAccount.NotAnnounced.selector, account.idOf(new Call[](0))));
        account.execute(new Call[](0));
    }

    // ------------------------------------------------------------------ what the calls can do

    function test_UsesAnAppInOneGo() public {
        App app = new App();
        Call[] memory calls = new Call[](3);
        calls[0] = Call(address(token), 0, abi.encodeCall(token.approve, (address(app), 7)));
        calls[1] = Call(address(app), 2 ether, abi.encodeCall(App.set, (42)));
        calls[2] = Call(FRIEND, 1, "");
        _executeLater(calls);
        assertEq(token.allowance(address(account), address(app)), 7);
        assertEq(app.number(), 42);
        assertEq(app.received(), 2 ether);
        assertEq(app.caller(), address(account));
        assertEq(FRIEND.balance, 1);
    }

    function test_AFailedCallUndoesEverything() public {
        App app = new App();
        Call[] memory calls = new Call[](2);
        calls[0] = Call(FRIEND, 1 ether, "");
        calls[1] = Call(address(app), 0, abi.encodeCall(App.fail, (7)));
        vm.startPrank(OWNER);
        bytes32 id = account.announce(calls);
        skip(3 days);
        vm.expectRevert(abi.encodeWithSelector(App.AppSaysNo.selector, 7));
        account.execute(calls);
        assertEq(FRIEND.balance, 0);
        // The owner can try it again without another three days.
        assertGt(account.announcement(id), 0);
    }

    function test_ACallNeedsAContract() public {
        Call[] memory calls = _call(FRIEND, 0, abi.encodeCall(App.set, (1)));
        vm.startPrank(OWNER);
        account.announce(calls);
        skip(3 days);
        vm.expectRevert(abi.encodeWithSelector(Address.AddressEmptyCode.selector, FRIEND));
        account.execute(calls);
    }

    function test_ReceivesNftsAndGivesThemAway() public {
        TestNft nft = new TestNft();
        TestItems items = new TestItems();
        nft.mint(address(account), 1);
        items.mint(address(account), 7, 3);
        uint256[] memory list = new uint256[](1);
        list[0] = 8;
        items.mintBatch(address(account), list, list);

        Call[] memory calls = new Call[](2);
        calls[0] = Call(address(nft), 0, abi.encodeCall(nft.transferFrom, (address(account), FRIEND, 1)));
        calls[1] = Call(address(items), 0, abi.encodeCall(items.safeTransferFrom, (address(account), FRIEND, 7, 2, "")));
        _executeLater(calls);
        assertEq(nft.ownerOf(1), FRIEND);
        assertEq(items.balanceOf(FRIEND, 7), 2);
    }

    function test_AnAppCannotActAsTheOwnerInBetween() public {
        Greedy greedy = new Greedy();
        KiwiAccount.Setup memory setup = _setup();
        setup.owner = address(greedy);
        account = _create(setup, 0);
        vm.deal(address(account), 10 ether);

        Call[] memory calls = _call(address(greedy), 5 ether, "");
        greedy.act(address(account), abi.encodeCall(KiwiAccount.announce, (calls)));
        skip(3 days);
        // It gets the money, and asks for a payment while the calls are still running.
        greedy.plan(address(account), abi.encodeCall(KiwiAccount.pay, (_payment(native, address(greedy), 1))));
        greedy.act(address(account), abi.encodeCall(KiwiAccount.execute, (calls)));
        assertEq(
            greedy.answer(), abi.encodeWithSelector(ReentrancyGuardTransient.ReentrancyGuardReentrantCall.selector)
        );
        assertEq(address(greedy).balance, 5 ether);
    }

    // ------------------------------------------------------------------ changes to the account itself

    function test_NobodyCanChangeTheAccountAtOnce() public {
        // The EntryPoint acts for the owner, but it does not get around the waiting time.
        address[4] memory callers = [OWNER, address(ENTRY_POINT), ANNA, STRANGER];
        for (uint256 i = 0; i < callers.length; ++i) {
            bytes memory refusal = abi.encodeWithSelector(KiwiRecoveryModule.NotAllowed.selector, callers[i]);
            vm.startPrank(callers[i]);
            vm.expectRevert(refusal);
            account.setLimit(native, 100 ether);
            vm.expectRevert(refusal);
            account.setGuardians(_list(STRANGER), 1);
            vm.expectRevert(refusal);
            account.offerOwnership(STRANGER);
            vm.stopPrank();
        }
    }

    function test_RaisesALimitAfterWaiting() public {
        Call[] memory calls = _toItself(abi.encodeCall(KiwiAccount.setLimit, (native, 5 ether)));
        vm.startPrank(OWNER);
        account.announce(calls);
        skip(3 days);
        account.pay(_payment(native, FRIEND, 0.4 ether));
        vm.expectEmit(address(account));
        emit SpendingLimits.LimitChanged(native, 5 ether);
        account.execute(calls);
        // The difference can be used at once. What was paid before still counts.
        assertEq(_left(native), 4.6 ether);
        skip(12 hours);
        assertEq(_left(native), 5 ether);
    }

    function test_SetsTheFirstLimitForAnAsset() public {
        _executeLater(_toItself(abi.encodeCall(KiwiAccount.setLimit, (STRANGER, 5))));
        (uint256 perDay, uint256 left) = account.limitOf(STRANGER);
        assertEq(perDay, 5);
        assertEq(left, 5);
    }

    function test_HandsTheAccountOver() public {
        Call[] memory offer = _toItself(abi.encodeCall(KiwiAccount.offerOwnership, (NEXT)));
        vm.startPrank(OWNER);
        bytes32 id = account.announce(_call(FRIEND, 1 ether, ""));
        account.announce(offer);
        skip(3 days);
        vm.expectEmit(address(account));
        emit KiwiAccount.OwnershipOffered(NEXT);
        account.execute(offer);
        vm.stopPrank();
        assertEq(account.owner(), OWNER);

        vm.expectRevert(abi.encodeWithSelector(KiwiRecoveryModule.NotAllowed.selector, STRANGER));
        vm.prank(STRANGER);
        account.acceptOwnership();

        vm.expectEmit(address(account));
        emit KiwiAccount.OwnerChanged(OWNER, NEXT);
        vm.prank(NEXT);
        account.acceptOwnership();
        assertEq(account.owner(), NEXT);

        // The old owner can do nothing any more, and what they have announced has ended.
        vm.expectRevert(abi.encodeWithSelector(KiwiRecoveryModule.NotAllowed.selector, OWNER));
        _pay(native, OWNER, 1);
        Call[] memory old = _call(FRIEND, 1 ether, "");
        assertNotEq(account.idOf(old), id);
        vm.expectRevert(abi.encodeWithSelector(KiwiAccount.NotAnnounced.selector, account.idOf(old)));
        vm.prank(NEXT);
        account.execute(old);
    }

    function test_AnOfferEnds() public {
        _executeLater(_toItself(abi.encodeCall(KiwiAccount.offerOwnership, (NEXT))));
        uint256 endsAt = vm.getBlockTimestamp() + 14 days;
        vm.warp(endsAt + 1);
        vm.expectRevert(abi.encodeWithSelector(KiwiRecoveryModule.TooLate.selector, endsAt));
        vm.prank(NEXT);
        account.acceptOwnership();
        vm.warp(endsAt);
        vm.prank(NEXT);
        account.acceptOwnership();
        assertEq(account.owner(), NEXT);
    }

    function test_ANewOwnerCannotAcceptTwice() public {
        _executeLater(_toItself(abi.encodeCall(KiwiAccount.offerOwnership, (NEXT))));
        vm.startPrank(NEXT);
        account.acceptOwnership();
        vm.expectRevert(abi.encodeWithSelector(KiwiRecoveryModule.NotAllowed.selector, NEXT));
        account.acceptOwnership();
    }

    function test_RefusesOwnersThatMakeNoSense() public {
        address[4] memory owners = [address(0), address(account), OWNER, ANNA];
        for (uint256 i = 0; i < owners.length; ++i) {
            Call[] memory calls = _toItself(abi.encodeCall(KiwiAccount.offerOwnership, (owners[i])));
            vm.startPrank(OWNER);
            account.announce(calls);
            skip(3 days);
            vm.expectRevert(abi.encodeWithSelector(KiwiRecoveryModule.BadOwner.selector, owners[i]));
            account.execute(calls);
            vm.stopPrank();
        }
    }

    /// The offer was fine. But since then, the new owner has become a guardian.
    function test_AGuardianCannotAcceptAnEarlierOffer() public {
        _executeLater(_toItself(abi.encodeCall(KiwiAccount.offerOwnership, (NEXT))));
        _executeLater(_toItself(abi.encodeCall(KiwiRecoveryModule.setGuardians, (_list(NEXT), 1))));
        vm.expectRevert(abi.encodeWithSelector(KiwiRecoveryModule.BadOwner.selector, NEXT));
        vm.prank(NEXT);
        account.acceptOwnership();
    }
}
