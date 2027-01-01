// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Call} from "../../src/Calls.sol";
import {KiwiAccount} from "../../src/KiwiAccount.sol";
import {KiwiAccountFactory} from "../../src/KiwiAccountFactory.sol";
import {TestToken} from "./Tokens.sol";
import {WithEntryPoint} from "./WithEntryPoint.sol";

/// @notice An account with an owner, limits and three guardians, of whom two have to agree.
abstract contract WithAccount is WithEntryPoint {
    uint256 internal constant OWNER_KEY = 0xA11CE;
    uint256 internal constant NEXT_KEY = 0xB0B;

    uint104 internal constant NATIVE_LIMIT = 1 ether;
    uint104 internal constant TOKEN_LIMIT = 100e18;
    uint104 internal constant FEE_LIMIT = 0.01 ether;

    address internal immutable OWNER = vm.addr(OWNER_KEY);
    /// A new address of the owner, for example after a loss.
    address internal immutable NEXT = vm.addr(NEXT_KEY);
    address internal immutable ANNA = makeAddr("anna");
    address internal immutable BEN = makeAddr("ben");
    address internal immutable CARA = makeAddr("cara");
    address internal immutable FRIEND = makeAddr("friend");
    address internal immutable STRANGER = makeAddr("stranger");

    KiwiAccountFactory internal factory;
    KiwiAccount internal account;
    TestToken internal token;
    address internal native;
    address internal fees;

    function setUp() public virtual {
        vm.warp(1_800_000_000);
        factory = new KiwiAccountFactory();
        native = factory.IMPLEMENTATION().NATIVE();
        fees = factory.IMPLEMENTATION().FEES();
        token = new TestToken();
        account = _create(_setup(), 0);
        _fund(account);
    }

    function _setup() internal view returns (KiwiAccount.Setup memory setup) {
        setup.owner = OWNER;
        setup.limits = new KiwiAccount.AssetLimit[](3);
        setup.limits[0] = KiwiAccount.AssetLimit(native, NATIVE_LIMIT);
        setup.limits[1] = KiwiAccount.AssetLimit(address(token), TOKEN_LIMIT);
        setup.limits[2] = KiwiAccount.AssetLimit(fees, FEE_LIMIT);
        setup.guardians = _list(ANNA, BEN, CARA);
        setup.threshold = 2;
    }

    /// @dev Creates an account without an operation. `KiwiAccountFactory.t.sol` shows the real way.
    function _create(KiwiAccount.Setup memory setup, bytes32 salt) internal returns (KiwiAccount) {
        vm.prank(factory.SENDER_CREATOR());
        return KiwiAccount(payable(factory.createAccount(setup, salt)));
    }

    function _fund(KiwiAccount to) internal {
        vm.deal(address(to), 100 ether);
        token.mint(address(to), 10_000e18);
    }

    // ------------------------------------------------------------------ what the owner does

    function _pay(address asset, address to, uint256 amount) internal {
        vm.prank(OWNER);
        account.pay(_payment(asset, to, amount));
    }

    /// @dev Announces calls, waits, and executes them.
    function _executeLater(Call[] memory calls) internal {
        vm.prank(OWNER);
        account.announce(calls);
        skip(account.DELAY());
        vm.prank(OWNER);
        account.execute(calls);
    }

    function _payment(address asset, address to, uint256 amount)
        internal
        pure
        returns (KiwiAccount.Payment[] memory payments)
    {
        payments = new KiwiAccount.Payment[](1);
        payments[0] = KiwiAccount.Payment(asset, to, amount);
    }

    function _call(address target, uint256 value, bytes memory data) internal pure returns (Call[] memory calls) {
        calls = new Call[](1);
        calls[0] = Call(target, value, data);
    }

    function _toItself(bytes memory data) internal view returns (Call[] memory) {
        return _call(address(account), 0, data);
    }

    function _left(address asset) internal view returns (uint256 left) {
        (, left) = account.limitOf(asset);
    }

    // ------------------------------------------------------------------ what the guardians do

    function _support(address guardian, address newOwner) internal {
        vm.prank(guardian);
        account.supportRecovery(newOwner);
    }

    function _supportAll(address newOwner) internal {
        _support(ANNA, newOwner);
        _support(BEN, newOwner);
        _support(CARA, newOwner);
    }

    function _list() internal pure returns (address[] memory) {
        return new address[](0);
    }

    function _list(address a) internal pure returns (address[] memory list) {
        list = new address[](1);
        list[0] = a;
    }

    function _list(address a, address b) internal pure returns (address[] memory list) {
        list = new address[](2);
        (list[0], list[1]) = (a, b);
    }

    function _list(address a, address b, address c) internal pure returns (address[] memory list) {
        list = new address[](3);
        (list[0], list[1], list[2]) = (a, b, c);
    }
}
