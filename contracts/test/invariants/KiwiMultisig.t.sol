// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";

import {Call} from "../../src/Calls.sol";
import {KiwiMultisig} from "../../src/KiwiMultisig.sol";

/// @notice Six people in any order, of whom only some are members. The contract keeps bits and counters. This keeps a
/// simple list of who has said what, and compares.
contract KiwiMultisigHandler is Test {
    struct Entry {
        bytes32 id;
        uint256 nonce;
        uint256 era;
        uint256 expiresAt;
        bool isExecuted;
        Call[] calls;
    }

    uint256 private constant PEOPLE = 6;

    KiwiMultisig public multisig;
    uint256 public paid;

    Entry[] private _entries;
    mapping(bytes32 id => mapping(address person => bool)) private _hasApproved;
    uint256 private _era;

    mapping(string what => uint256) public count;

    constructor() {
        vm.warp(1_800_000_000);
        address[] memory members = new address[](3);
        for (uint256 i = 0; i < members.length; ++i) {
            members[i] = _person(i);
        }
        multisig = new KiwiMultisig(members, 2);
        vm.deal(address(multisig), 1_000 ether);
    }

    function propose(uint256 person, uint256 amount) external {
        Call[] memory calls = new Call[](1);
        calls[0] = Call(makeAddr("friend"), bound(amount, 1, 1 ether), "");
        _propose(_person(person), calls);
    }

    /// Other members, or another threshold.
    function proposeMembers(uint256 person, uint256 first, uint256 size, uint256 threshold) external {
        address[] memory members = new address[](bound(size, 1, PEOPLE));
        for (uint256 i = 0; i < members.length; ++i) {
            members[i] = _person(bound(first, 0, PEOPLE) + i);
        }
        // Sometimes more than there are members, which must fail.
        threshold = bound(threshold, 1, members.length + 1);
        Call[] memory calls = new Call[](1);
        calls[0] = Call(address(multisig), 0, abi.encodeCall(KiwiMultisig.setMembers, (members, threshold)));
        _propose(_person(person), calls);
    }

    function approve(uint256 person, uint256 which) external {
        if (_entries.length == 0) return;
        Entry storage entry = _entry(which);
        address caller = _person(person);
        bool isPossible = _isOpen(entry) && multisig.isMember(caller) && !_hasApproved[entry.id][caller];
        vm.prank(caller);
        try multisig.approve(entry.id) {
            assertTrue(isPossible, "an approval that must not count");
            _hasApproved[entry.id][caller] = true;
            ++count["approved"];
        } catch {
            assertFalse(isPossible, "refused an approval");
        }
    }

    function withdrawApproval(uint256 person, uint256 which) external {
        if (_entries.length == 0) return;
        Entry storage entry = _entry(which);
        address caller = _person(person);
        bool isPossible = _isOpen(entry) && multisig.isMember(caller) && _hasApproved[entry.id][caller];
        vm.prank(caller);
        try multisig.withdrawApproval(entry.id) {
            assertTrue(isPossible);
            _hasApproved[entry.id][caller] = false;
        } catch {
            assertFalse(isPossible);
        }
    }

    function execute(uint256 person, uint256 which) external {
        if (_entries.length == 0) return;
        Entry storage entry = _entry(which);
        address caller = _person(person);
        bool isEnough = _isOpen(entry) && multisig.isMember(caller) && _approvalsOf(entry.id) >= _threshold();
        bool isChange = entry.calls[0].target == address(multisig);
        vm.prank(caller);
        try multisig.execute(entry.nonce, entry.calls) {
            assertTrue(isEnough, "executed without enough approvals");
            entry.isExecuted = true;
            paid += entry.calls[0].value;
            if (isChange) ++_era;
            ++count[isChange ? "changed members" : "paid"];
        } catch {
            // A change can still fail, because of an impossible threshold.
            assertTrue(!isEnough || isChange, "refused although enough members agree");
        }
    }

    function wait(uint256 time) external {
        skip(bound(time, 1, 10 days));
    }

    /// What the contract says about every proposal is what the simple list says.
    function check() external view {
        (address[] memory members, uint256 threshold) = multisig.members();
        assertGt(threshold, 0);
        assertLe(threshold, members.length);
        for (uint256 i = 0; i < members.length; ++i) {
            assertTrue(multisig.isMember(members[i]));
            assertNotEq(members[i], address(0));
        }
        for (uint256 i = 0; i < _entries.length; ++i) {
            Entry storage entry = _entries[i];
            (uint256 expiresAt, uint256 approvals) = multisig.proposal(entry.id);
            bool isThere = !entry.isExecuted && entry.era == _era;
            assertEq(expiresAt, isThere ? entry.expiresAt : 0);
            assertEq(approvals, isThere ? _approvalsOf(entry.id) : 0);
        }
    }

    function _propose(address caller, Call[] memory calls) private {
        bool isMember = multisig.isMember(caller);
        vm.prank(caller);
        try multisig.propose(calls) returns (bytes32 id, uint256 nonce) {
            assertTrue(isMember, "a stranger has proposed something");
            Entry storage entry = _entries.push();
            (entry.id, entry.nonce, entry.era) = (id, nonce, _era);
            entry.expiresAt = vm.getBlockTimestamp() + 30 days;
            entry.calls.push(calls[0]);
            _hasApproved[id][caller] = true;
        } catch {
            assertFalse(isMember);
        }
    }

    /// Mostly one of the last, because those are still open.
    function _entry(uint256 which) private view returns (Entry storage) {
        uint256 back = which % (which % 5 == 0 ? _entries.length : 3);
        return _entries[_entries.length - 1 - (back < _entries.length ? back : 0)];
    }

    function _isOpen(Entry storage entry) private view returns (bool) {
        return !entry.isExecuted && entry.era == _era && vm.getBlockTimestamp() <= entry.expiresAt;
    }

    function _approvalsOf(bytes32 id) private view returns (uint256 approvals) {
        (address[] memory members,) = multisig.members();
        for (uint256 i = 0; i < members.length; ++i) {
            if (_hasApproved[id][members[i]]) ++approvals;
        }
    }

    function _threshold() private view returns (uint256 threshold) {
        (, threshold) = multisig.members();
    }

    function _person(uint256 which) private pure returns (address) {
        return address(uint160(1000 + which % PEOPLE));
    }
}

contract KiwiMultisigInvariants is Test {
    KiwiMultisigHandler private _handler;

    function setUp() public {
        _handler = new KiwiMultisigHandler();
        targetContract(address(_handler));
        bytes4[] memory selectors = new bytes4[](6);
        selectors[0] = KiwiMultisigHandler.propose.selector;
        selectors[1] = KiwiMultisigHandler.proposeMembers.selector;
        selectors[2] = KiwiMultisigHandler.approve.selector;
        selectors[3] = KiwiMultisigHandler.withdrawApproval.selector;
        selectors[4] = KiwiMultisigHandler.execute.selector;
        selectors[5] = KiwiMultisigHandler.wait.selector;
        targetSelector(FuzzSelector(address(_handler), selectors));
    }

    function invariant_ProposalsAreAsTheMembersSaid() public view {
        _handler.check();
    }

    function invariant_OnlyWhatWasExecutedHasLeft() public view {
        assertEq(address(_handler.multisig()).balance, 1_000 ether - _handler.paid());
    }
}
