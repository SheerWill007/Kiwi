// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {KiwiMultisig} from "../../src/KiwiMultisig.sol";
import {WithAccount} from "../helpers/WithAccount.sol";

/// @notice Somebody with one key calls any function with any data, and the contracts refuse nearly everything. These
/// tests know nothing about how the contracts work. So they could find a check that is missing.
/// forge-config: default.invariant.fail-on-revert = false
/// forge-config: ci.invariant.fail-on-revert = false
contract AnyCallToTheAccountInvariants is WithAccount {
    function setUp() public override {
        super.setUp();
        // An account is a small proxy, so this says which functions stand behind it.
        string[] memory artifacts = new string[](1);
        artifacts[0] = "KiwiAccount";
        targetInterface(FuzzInterface(address(account), artifacts));
        // The owner, two guardians of three, and somebody who has nothing to do with it. No time passes.
        targetSender(OWNER);
        targetSender(ANNA);
        targetSender(BEN);
        targetSender(STRANGER);
    }

    function invariant_NoMoreThanTheLimitsLeaves() public view {
        assertGe(address(account).balance, 100 ether - NATIVE_LIMIT);
        assertGe(token.balanceOf(address(account)), 10_000e18 - TOKEN_LIMIT);
    }

    function invariant_NothingBecomesLessSafe() public view {
        assertEq(account.owner(), OWNER);
        (address[] memory guardians, uint256 threshold) = account.guardians();
        assertEq(guardians, _list(ANNA, BEN, CARA));
        assertEq(threshold, 2);
        (uint256 perDay,) = account.limitOf(native);
        assertLe(perDay, NATIVE_LIMIT);
        (perDay,) = account.limitOf(address(token));
        assertLe(perDay, TOKEN_LIMIT);
        (perDay,) = account.limitOf(fees);
        assertLe(perDay, FEE_LIMIT);
        // Two guardians are enough to start a recovery, but not to make it final.
        (,, bool isFinal) = account.recovery();
        assertFalse(isFinal);
    }
}

/// forge-config: default.invariant.fail-on-revert = false
/// forge-config: ci.invariant.fail-on-revert = false
contract AnyCallToTheMultisigInvariants is WithAccount {
    KiwiMultisig private _multisig;

    function setUp() public override {
        super.setUp();
        _multisig = new KiwiMultisig(_list(ANNA, BEN, CARA), 2);
        vm.deal(address(_multisig), 10 ether);
        targetContract(address(_multisig));
        // One member alone, and a stranger.
        targetSender(ANNA);
        targetSender(STRANGER);
    }

    function invariant_OneMemberCanDoNothingAlone() public view {
        assertEq(address(_multisig).balance, 10 ether);
        (address[] memory members, uint256 threshold) = _multisig.members();
        assertEq(members, _list(ANNA, BEN, CARA));
        assertEq(threshold, 2);
    }
}
