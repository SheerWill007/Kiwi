// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {PackedUserOperation} from "@openzeppelin/contracts/interfaces/IERC4337.sol";

import {Call} from "../../src/Calls.sol";
import {KiwiAccount} from "../../src/KiwiAccount.sol";
import {WithAccount} from "../helpers/WithAccount.sol";

/// @notice Everybody at once, in any order: somebody with the owner's key who wants as much as possible, three guardians
/// who disagree, and time that passes. The key can be the owner's or a thief's. The account cannot know.
contract KiwiAccountHandler is WithAccount {
    struct Outflow {
        uint256 time;
        /// All that has left before.
        uint256 before;
    }

    uint256 private constant KEYS = 3;

    /// What has left through payments within the limits, for each asset, and through fees.
    mapping(address asset => uint256) public gone;
    mapping(address asset => Outflow[]) private _history;

    mapping(bytes32 id => uint256) private _announcedAt;
    Call[][] private _announced;
    uint256 private _recoverySince;

    /// How often something has worked. Without a look at this, the runs could miss what matters.
    mapping(string what => uint256) public count;

    constructor() {
        setUp();
    }

    // ------------------------------------------------------------------ somebody with the key

    function pay(uint256 which, uint256 amount, uint256 mode) external {
        address asset = which % 2 == 0 ? native : address(token);
        uint256 left = _left(asset);
        // Often exactly what is left, and sometimes more.
        amount = mode % 3 == 0 ? left : bound(amount, 1, uint256(TOKEN_LIMIT));
        bool isFrozen = _isFrozen();
        vm.prank(account.owner());
        try account.pay(_payment(asset, STRANGER, amount)) {
            assertFalse(isFrozen, "paid during a final recovery");
            assertLe(amount, left);
            _note(asset, amount);
            ++count["paid"];
        } catch {
            assertTrue(isFrozen || amount == 0 || amount > left, "refused a payment within the limit");
            if (isFrozen) ++count["refused while frozen"];
        }
    }

    function operate(uint256 price, uint256 what) external {
        bytes memory data = "";
        if (what % 3 == 1) data = abi.encodeCall(KiwiAccount.pay, (_payment(native, STRANGER, 100 ether)));
        if (what % 3 == 2) data = abi.encodeCall(KiwiAccount.announce, (_call(STRANGER, what, "")));
        PackedUserOperation[] memory operations = new PackedUserOperation[](1);
        operations[0] = _operation(address(account), data);
        operations[0].gasFees = _pack(0, uint128(bound(price, 1, 10 gwei)));
        operations[0] = _sign(operations[0], _keyOf(account.owner()));

        bool isFrozen = _isFrozen();
        uint256 before = address(account).balance;
        vm.prank(BUNDLER, BUNDLER);
        try ENTRY_POINT.handleOps(operations, BUNDLER) {
            assertFalse(isFrozen, "an operation during a final recovery");
            _note(fees, before - address(account).balance);
            ++count["operated"];
            if (what % 3 == 2) _remember(_call(STRANGER, what, ""));
        } catch {}
    }

    function announce(uint256 amount) external {
        Call[] memory calls = _call(STRANGER, bound(amount, 1, 1 ether), "");
        vm.prank(account.owner());
        account.announce(calls);
        _remember(calls);
    }

    function execute(uint256 which) external {
        if (_announced.length == 0) return;
        Call[] memory calls = _announced[which % _announced.length];
        bytes32 id = account.idOf(calls);
        uint256 since = _announcedAt[id];
        bool isFrozen = _isFrozen();
        vm.prank(account.owner());
        try account.execute(calls) {
            assertFalse(isFrozen, "executed during a final recovery");
            assertGt(since, 0, "never announced to this owner, or cancelled, or executed before");
            assertGe(vm.getBlockTimestamp(), since + 3 days);
            assertLe(vm.getBlockTimestamp(), since + 17 days);
            delete _announcedAt[id];
            ++count["executed"];
        } catch {}
    }

    function cancel(uint256 which) external {
        if (_announced.length == 0) return;
        bytes32 id = account.idOf(_announced[which % _announced.length]);
        vm.prank(account.owner());
        try account.cancel(id) {
            delete _announcedAt[id];
        } catch {}
    }

    function cancelAll(uint256 dice) external {
        if (dice % 4 != 0) return;
        vm.prank(account.owner());
        account.cancelAll();
    }

    function cancelRecovery(uint256 dice) external {
        // Rarely enough that some recoveries get through.
        if (dice % 4 != 0) return;
        bool isFrozen = _isFrozen();
        (, uint256 readyAt,) = account.recovery();
        vm.prank(account.owner());
        try account.cancelRecovery() {
            assertTrue(!isFrozen || vm.getBlockTimestamp() > readyAt + 30 days, "cancelled a final recovery");
            ++count["cancelled a recovery"];
        } catch {}
        _follow();
    }

    // ------------------------------------------------------------------ guardians

    function support(uint256 guardian, uint256 key) external {
        // Guardians usually join a recovery that has started.
        (address newOwner,,) = account.recovery();
        if (newOwner == address(0) || key % 5 == 0) newOwner = vm.addr(bound(key, 1, KEYS));
        vm.prank(_guardian(guardian));
        try account.supportRecovery(newOwner) {} catch {}
        _follow();
    }

    function withdrawSupport(uint256 guardian, uint256 dice) external {
        if (dice % 4 != 0) return;
        vm.prank(_guardian(guardian));
        try account.withdrawSupport() {} catch {}
        _follow();
    }

    function finishRecovery(uint256 key, uint256 dice) external {
        address before = account.owner();
        (address newOwner, uint256 readyAt,) = account.recovery();
        // Mostly the right person, and often at the first possible moment or a second too early.
        address person = newOwner == address(0) || dice % 5 == 0 ? vm.addr(bound(key, 1, KEYS)) : newOwner;
        if (readyAt > vm.getBlockTimestamp() && dice % 3 == 0) vm.warp(readyAt - dice % 2);
        vm.prank(person);
        try account.finishRecovery() {
            assertEq(person, newOwner);
            assertEq(account.owner(), person);
            assertNotEq(person, before);
            assertGe(vm.getBlockTimestamp(), _recoverySince + 7 days, "a recovery without the full waiting time");
            ++count["recovered"];
        } catch {
            assertEq(account.owner(), before);
        }
        _follow();
    }

    // ------------------------------------------------------------------ time

    function wait(uint256 time) external {
        skip(bound(time, 1, 4 days));
    }

    // ------------------------------------------------------------------ checks

    /// Between any two moments, no more than the limit has left, plus what has flowed back since.
    function checkLimit(address asset, uint256 limit) external view {
        Outflow[] storage history = _history[asset];
        for (uint256 i = 0; i < history.length; ++i) {
            uint256 since = gone[asset] - history[i].before;
            assertLe(since, limit + limit * (vm.getBlockTimestamp() - history[i].time) / 1 days);
        }
    }

    function checkVotes() external view {
        (address newOwner,, bool isFinal) = account.recovery();
        uint256 votes = _votesFor(newOwner);
        if (newOwner == address(0)) assertFalse(isFinal);
        else assertGe(votes, 2, "a recovery without enough votes");
        if (isFinal) assertEq(votes, 3, "final, but not everybody agrees");
    }

    function getAccount() external view returns (KiwiAccount) {
        return account;
    }

    function _note(address asset, uint256 amount) private {
        _history[asset].push(Outflow(vm.getBlockTimestamp(), gone[asset]));
        gone[asset] += amount;
    }

    function _remember(Call[] memory calls) private {
        bytes32 id = account.idOf(calls);
        _announcedAt[id] = vm.getBlockTimestamp();
        Call[] storage copy = _announced.push();
        copy.push(calls[0]);
    }

    /// Notes since when the current recovery has been waiting. It must never be earlier than the votes allow.
    function _follow() private {
        (address newOwner, uint256 readyAt,) = account.recovery();
        if (newOwner == address(0)) _recoverySince = type(uint256).max / 2;
        else if (readyAt == vm.getBlockTimestamp() + 7 days) _recoverySince = vm.getBlockTimestamp();
        else assertEq(readyAt, _recoverySince + 7 days, "the waiting time has changed");
    }

    function _votesFor(address newOwner) private view returns (uint256 votes) {
        for (uint256 i = 0; i < 3; ++i) {
            (address supported,) = account.voteOf(_guardian(i));
            if (supported == newOwner) ++votes;
        }
    }

    function _isFrozen() private view returns (bool isFinal) {
        (,, isFinal) = account.recovery();
    }

    function _guardian(uint256 which) private view returns (address) {
        return [ANNA, BEN, CARA][which % 3];
    }

    function _keyOf(address person) private view returns (uint256) {
        if (person == OWNER) return OWNER_KEY;
        for (uint256 key = 1; key <= KEYS; ++key) {
            if (vm.addr(key) == person) return key;
        }
        revert("an owner from nowhere");
    }
}

contract KiwiAccountInvariants is WithAccount {
    KiwiAccountHandler private _handler;

    function setUp() public override {
        // `vm.addr` with a key of one digit is as good as any other here.
        vm.warp(1_800_000_000);
        _handler = new KiwiAccountHandler();
        account = _handler.getAccount();
        native = account.NATIVE();
        fees = account.FEES();
        targetContract(address(_handler));
        bytes4[] memory selectors = new bytes4[](11);
        selectors[0] = KiwiAccountHandler.pay.selector;
        selectors[1] = KiwiAccountHandler.operate.selector;
        selectors[2] = KiwiAccountHandler.announce.selector;
        selectors[3] = KiwiAccountHandler.execute.selector;
        selectors[4] = KiwiAccountHandler.cancel.selector;
        selectors[5] = KiwiAccountHandler.cancelRecovery.selector;
        selectors[6] = KiwiAccountHandler.support.selector;
        selectors[7] = KiwiAccountHandler.withdrawSupport.selector;
        selectors[8] = KiwiAccountHandler.finishRecovery.selector;
        selectors[9] = KiwiAccountHandler.wait.selector;
        selectors[10] = KiwiAccountHandler.cancelAll.selector;
        targetSelector(FuzzSelector(address(_handler), selectors));
    }

    function invariant_NeverMoreThanTheLimitsAtOnce() public view {
        _handler.checkLimit(native, NATIVE_LIMIT);
        _handler.checkLimit(fees, FEE_LIMIT);
        (uint256 perDay, uint256 left) = account.limitOf(native);
        assertLe(left, perDay);
        (perDay, left) = account.limitOf(fees);
        assertLe(left, perDay);
    }

    function invariant_ARecoveryNeedsItsVotes() public view {
        _handler.checkVotes();
    }

    function invariant_TheAccountAlwaysHasAnOwnerWhoIsNoGuardian() public view {
        assertNotEq(account.owner(), address(0));
        assertFalse(account.isGuardian(account.owner()));
    }
}
