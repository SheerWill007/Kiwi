// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Address} from "@openzeppelin/contracts/utils/Address.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";

import {Call} from "../src/Calls.sol";
import {KiwiAccount} from "../src/KiwiAccount.sol";
import {KiwiMultisig} from "../src/KiwiMultisig.sol";
import {KiwiRecoveryModule} from "../src/KiwiRecoveryModule.sol";
import {App, Greedy} from "./helpers/Others.sol";
import {TestItems, TestNft} from "./helpers/Tokens.sol";
import {WithAccount} from "./helpers/WithAccount.sol";

contract KiwiMultisigTest is WithAccount {
    KiwiMultisig private _multisig;

    function setUp() public override {
        super.setUp();
        _multisig = new KiwiMultisig(_list(ANNA, BEN, CARA), 2);
        vm.deal(address(_multisig), 10 ether);
    }

    // ------------------------------------------------------------------ the usual way

    function test_TwoOfThreeMembersPay() public {
        Call[] memory calls = _call(FRIEND, 1 ether, "");
        bytes32 id = _multisig.idOf(0, calls);
        uint256 expiresAt = vm.getBlockTimestamp() + 30 days;

        vm.expectEmit(address(_multisig));
        emit KiwiMultisig.Proposed(id, ANNA, 0, calls, expiresAt);
        vm.expectEmit(address(_multisig));
        emit KiwiMultisig.Approved(id, ANNA);
        vm.prank(ANNA);
        (bytes32 returned, uint256 nonce) = _multisig.propose(calls);
        assertEq(returned, id);
        assertEq(nonce, 0);
        _expectProposal(id, expiresAt, 1);
        assertTrue(_multisig.hasApproved(id, ANNA));
        assertFalse(_multisig.hasApproved(id, BEN));
        assertFalse(_multisig.hasApproved(id, STRANGER));

        vm.expectRevert(abi.encodeWithSelector(KiwiMultisig.NotEnoughApprovals.selector, 1, 2));
        _execute(ANNA, 0, calls);

        vm.expectEmit(address(_multisig));
        emit KiwiMultisig.Approved(id, BEN);
        _approve(BEN, id);
        _expectProposal(id, expiresAt, 2);

        // Any member can execute it.
        vm.expectEmit(address(_multisig));
        emit KiwiMultisig.Executed(id, CARA);
        _execute(CARA, 0, calls);
        assertEq(FRIEND.balance, 1 ether);

        // It works once.
        _expectProposal(id, 0, 0);
        assertFalse(_multisig.hasApproved(id, ANNA));
        vm.expectRevert(abi.encodeWithSelector(KiwiMultisig.NotOpen.selector, id));
        _execute(CARA, 0, calls);
        vm.expectRevert(abi.encodeWithSelector(KiwiMultisig.NotOpen.selector, id));
        _approve(CARA, id);
    }

    function test_TheSameCallsCanBeProposedTwice() public {
        Call[] memory calls = _call(FRIEND, 1 ether, "");
        bytes32 first = _propose(ANNA, calls);
        bytes32 second = _propose(ANNA, calls);
        assertNotEq(first, second);
        _approve(BEN, first);
        // Approving one of them says nothing about the other.
        _expectProposal(second, vm.getBlockTimestamp() + 30 days, 1);
        _execute(ANNA, 0, calls);
        vm.expectRevert(abi.encodeWithSelector(KiwiMultisig.NotEnoughApprovals.selector, 1, 2));
        _execute(ANNA, 1, calls);
    }

    function test_AMemberHasOneVote() public {
        bytes32 id = _propose(ANNA, _call(FRIEND, 1 ether, ""));
        vm.expectRevert(abi.encodeWithSelector(KiwiMultisig.AlreadyApproved.selector, ANNA));
        _approve(ANNA, id);
    }

    function test_AMemberCanChangeTheirMind() public {
        Call[] memory calls = _call(FRIEND, 1 ether, "");
        bytes32 id = _propose(ANNA, calls);
        _approve(BEN, id);
        vm.expectEmit(address(_multisig));
        emit KiwiMultisig.ApprovalWithdrawn(id, ANNA);
        vm.prank(ANNA);
        _multisig.withdrawApproval(id);
        _expectProposal(id, vm.getBlockTimestamp() + 30 days, 1);
        assertFalse(_multisig.hasApproved(id, ANNA));
        assertTrue(_multisig.hasApproved(id, BEN));

        vm.expectRevert(abi.encodeWithSelector(KiwiMultisig.NotApproved.selector, ANNA));
        vm.prank(ANNA);
        _multisig.withdrawApproval(id);
        vm.expectRevert(abi.encodeWithSelector(KiwiMultisig.NotEnoughApprovals.selector, 1, 2));
        _execute(ANNA, 0, calls);
        _approve(CARA, id);
        _execute(ANNA, 0, calls);
        assertEq(FRIEND.balance, 1 ether);
    }

    function test_OnlyMembersCanDoAnything() public {
        Call[] memory calls = _call(FRIEND, 1 ether, "");
        bytes32 id = _propose(ANNA, calls);
        _approve(BEN, id);
        address[3] memory others = [STRANGER, address(_multisig), address(0)];
        for (uint256 i = 0; i < others.length; ++i) {
            bytes memory refusal = abi.encodeWithSelector(KiwiMultisig.NotAllowed.selector, others[i]);
            vm.expectRevert(refusal);
            _propose(others[i], calls);
            vm.expectRevert(refusal);
            _approve(others[i], id);
            vm.expectRevert(refusal);
            vm.prank(others[i]);
            _multisig.withdrawApproval(id);
            vm.expectRevert(refusal);
            _execute(others[i], 0, calls);
        }
    }

    function test_AForgottenProposalEnds() public {
        Call[] memory calls = _call(FRIEND, 1 ether, "");
        uint256 expiresAt = vm.getBlockTimestamp() + 30 days;
        bytes32 id = _propose(ANNA, calls);
        _approve(BEN, id);
        bytes memory expired = abi.encodeWithSelector(KiwiMultisig.Expired.selector, expiresAt);

        vm.warp(expiresAt + 1);
        vm.expectRevert(expired);
        _approve(CARA, id);
        vm.expectRevert(expired);
        vm.prank(ANNA);
        _multisig.withdrawApproval(id);
        vm.expectRevert(expired);
        _execute(ANNA, 0, calls);

        vm.warp(expiresAt);
        _execute(ANNA, 0, calls);
    }

    function testFuzz_OnlyExactlyWhatWasApproved(uint256 nonce, address target, uint256 value, bytes memory data)
        public
    {
        Call[] memory calls = _call(FRIEND, 1 ether, hex"01");
        vm.assume(nonce != 0 || target != FRIEND || value != 1 ether || keccak256(data) != keccak256(hex"01"));
        _approve(BEN, _propose(ANNA, calls));
        Call[] memory other = _call(target, value, data);
        vm.expectRevert(abi.encodeWithSelector(KiwiMultisig.NotOpen.selector, _multisig.idOf(nonce, other)));
        _execute(ANNA, nonce, other);
    }

    function test_AnIdBelongsToOneMultisigOnOneNetwork() public {
        Call[] memory calls = _call(FRIEND, 1 ether, "");
        bytes32 id = _multisig.idOf(0, calls);
        assertNotEq(new KiwiMultisig(_list(ANNA, BEN, CARA), 2).idOf(0, calls), id);
        vm.chainId(10);
        assertNotEq(_multisig.idOf(0, calls), id);
    }

    // ------------------------------------------------------------------ calls

    function test_AFailedCallUndoesEverything() public {
        App app = new App();
        Call[] memory calls = new Call[](2);
        calls[0] = Call(FRIEND, 1 ether, "");
        calls[1] = Call(address(app), 0, abi.encodeCall(App.fail, (7)));
        bytes32 id = _propose(ANNA, calls);
        _approve(BEN, id);
        vm.expectRevert(abi.encodeWithSelector(App.AppSaysNo.selector, 7));
        _execute(ANNA, 0, calls);
        assertEq(FRIEND.balance, 0);
        // It is still open, so the members can try it again.
        _expectProposal(id, vm.getBlockTimestamp() + 30 days, 2);
    }

    function test_ACallNeedsAContract() public {
        Call[] memory calls = _call(FRIEND, 0, abi.encodeCall(App.set, (1)));
        _approve(BEN, _propose(ANNA, calls));
        vm.expectRevert(abi.encodeWithSelector(Address.AddressEmptyCode.selector, FRIEND));
        _execute(ANNA, 0, calls);
    }

    function test_AMemberCannotExecuteInBetween() public {
        Greedy greedy = new Greedy();
        _multisig = new KiwiMultisig(_list(ANNA, address(greedy)), 1);
        vm.deal(address(_multisig), 10 ether);
        Call[] memory calls = _call(address(greedy), 1 ether, "");
        _propose(ANNA, calls);
        _propose(ANNA, calls);
        greedy.plan(address(_multisig), abi.encodeCall(KiwiMultisig.execute, (1, calls)));
        _execute(ANNA, 0, calls);
        assertEq(
            greedy.answer(), abi.encodeWithSelector(ReentrancyGuardTransient.ReentrancyGuardReentrantCall.selector)
        );
        assertEq(address(greedy).balance, 1 ether);
    }

    function test_ReceivesMoney() public {
        (bool success,) = address(_multisig).call{value: 1 ether}("");
        assertTrue(success);
        assertEq(address(_multisig).balance, 11 ether);
    }

    function test_ReceivesNfts() public {
        new TestNft().mint(address(_multisig), 1);
        new TestItems().mint(address(_multisig), 7, 3);
    }

    // ------------------------------------------------------------------ members

    function test_AChangeOfMembersEndsAllOpenProposals() public {
        Call[] memory change = _call(address(_multisig), 0, _setMembers(_list(BEN, CARA, FRIEND), 2));
        Call[] memory theft = _call(ANNA, 10 ether, "");
        bytes32 id = _propose(ANNA, theft);
        _approve(BEN, id);

        _approve(CARA, _propose(BEN, change));
        vm.expectEmit(address(_multisig));
        emit KiwiMultisig.MembersChanged(_list(BEN, CARA, FRIEND), 2);
        _execute(BEN, 1, change);

        (address[] memory members, uint256 threshold) = _multisig.members();
        assertEq(members, _list(BEN, CARA, FRIEND));
        assertEq(threshold, 2);
        assertFalse(_multisig.isMember(ANNA));
        _expectProposal(id, 0, 0);
        assertFalse(_multisig.hasApproved(id, BEN));
        vm.expectRevert(abi.encodeWithSelector(KiwiMultisig.NotOpen.selector, id));
        _execute(BEN, 0, theft);
        vm.expectRevert(abi.encodeWithSelector(KiwiMultisig.NotOpen.selector, id));
        _approve(FRIEND, id);
        vm.expectRevert(abi.encodeWithSelector(KiwiMultisig.NotAllowed.selector, ANNA));
        _propose(ANNA, theft);
    }

    function test_OnlyTheMultisigChangesItsMembers() public {
        address[2] memory others = [ANNA, STRANGER];
        for (uint256 i = 0; i < others.length; ++i) {
            vm.expectRevert(abi.encodeWithSelector(KiwiMultisig.NotAllowed.selector, others[i]));
            vm.prank(others[i]);
            _multisig.setMembers(_list(others[i]), 1);
        }
    }

    function test_RefusesMembersThatMakeNoSense() public {
        address itself = vm.computeCreateAddress(address(this), vm.getNonce(address(this)));
        address[3] memory bad = [itself, address(0), ANNA];
        for (uint256 i = 0; i < bad.length; ++i) {
            if (i > 0) itself = address(0);
            vm.expectRevert(abi.encodeWithSelector(KiwiMultisig.BadMember.selector, bad[i]));
            new KiwiMultisig(_list(ANNA, bad[i]), 1);
        }
    }

    function testFuzz_TheThresholdMustBePossible(uint256 count, uint256 threshold) public {
        count = bound(count, 0, 22);
        threshold = bound(threshold, 0, 24);
        address[] memory members = new address[](count);
        for (uint256 i = 0; i < count; ++i) {
            members[i] = address(uint160(1000 + i));
        }
        if (count > 20 || threshold == 0 || threshold > count) {
            vm.expectRevert(abi.encodeWithSelector(KiwiMultisig.BadThreshold.selector, count, threshold));
            new KiwiMultisig(members, threshold);
            return;
        }
        _multisig = new KiwiMultisig(members, threshold);
        vm.deal(address(_multisig), 1);
        Call[] memory calls = _call(FRIEND, 1, "");
        bytes32 id = _propose(members[count - 1], calls);
        // Exactly the threshold is enough, whoever approves.
        for (uint256 i = 0; i + 1 < threshold; ++i) {
            vm.expectRevert(abi.encodeWithSelector(KiwiMultisig.NotEnoughApprovals.selector, i + 1, threshold));
            _execute(members[0], 0, calls);
            _approve(members[i], id);
        }
        _execute(members[0], 0, calls);
        assertEq(FRIEND.balance, 1);
    }

    // ------------------------------------------------------------------ together with the other contracts

    function test_OwnsAnAccount() public {
        KiwiAccount.Setup memory setup = _setup();
        setup.owner = address(_multisig);
        setup.guardians = _list(FRIEND);
        setup.threshold = 1;
        account = _create(setup, 0);
        _fund(account);

        Call[] memory large = _call(STRANGER, 50 ether, "");
        _agree(_call(address(account), 0, abi.encodeCall(KiwiAccount.pay, (_payment(native, STRANGER, 1 ether)))));
        _agree(_call(address(account), 0, abi.encodeCall(KiwiAccount.announce, (large))));
        skip(3 days);
        _agree(_call(address(account), 0, abi.encodeCall(KiwiAccount.execute, (large))));
        assertEq(STRANGER.balance, 51 ether);
    }

    function test_IsAGuardian() public {
        KiwiAccount.Setup memory setup = _setup();
        setup.guardians = _list(address(_multisig));
        setup.threshold = 1;
        account = _create(setup, 0);
        _agree(_call(address(account), 0, abi.encodeCall(KiwiRecoveryModule.supportRecovery, (NEXT))));
        skip(7 days);
        vm.prank(NEXT);
        account.finishRecovery();
        assertEq(account.owner(), NEXT);
    }

    // ------------------------------------------------------------------ helpers

    function _agree(Call[] memory calls) private {
        vm.prank(ANNA);
        (bytes32 id, uint256 nonce) = _multisig.propose(calls);
        _approve(BEN, id);
        _execute(BEN, nonce, calls);
    }

    function _propose(address member, Call[] memory calls) private returns (bytes32 id) {
        vm.prank(member);
        (id,) = _multisig.propose(calls);
    }

    function _approve(address member, bytes32 id) private {
        vm.prank(member);
        _multisig.approve(id);
    }

    function _execute(address member, uint256 nonce, Call[] memory calls) private {
        vm.prank(member);
        _multisig.execute(nonce, calls);
    }

    function _setMembers(address[] memory members, uint256 threshold) private pure returns (bytes memory) {
        return abi.encodeCall(KiwiMultisig.setMembers, (members, threshold));
    }

    function _expectProposal(bytes32 id, uint256 expiresAt, uint256 approvals) private view {
        (uint256 foundExpiresAt, uint256 foundApprovals) = _multisig.proposal(id);
        assertEq(foundExpiresAt, expiresAt);
        assertEq(foundApprovals, approvals);
    }
}
