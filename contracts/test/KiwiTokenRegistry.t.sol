// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {
    IAccessControlDefaultAdminRules
} from "@openzeppelin/contracts/access/extensions/IAccessControlDefaultAdminRules.sol";
import {Test} from "forge-std/Test.sol";

import {KiwiTokenRegistry} from "../src/KiwiTokenRegistry.sol";
import {App} from "./helpers/Others.sol";
import {TestToken} from "./helpers/Tokens.sol";

contract KiwiTokenRegistryTest is Test {
    address private immutable ADMIN = makeAddr("admin");
    address private immutable CURATOR = makeAddr("curator");
    address private immutable STRANGER = makeAddr("stranger");

    KiwiTokenRegistry private _registry;
    address private _token;
    bytes32 private _role;

    function setUp() public {
        vm.warp(1_800_000_000);
        address[] memory curators = new address[](1);
        curators[0] = CURATOR;
        _registry = new KiwiTokenRegistry(ADMIN, curators);
        _role = _registry.CURATOR_ROLE();
        _token = address(new TestToken());
    }

    function test_ATokenCountsAfterADay() public {
        uint256 from = vm.getBlockTimestamp() + 1 days;
        vm.expectEmit(address(_registry));
        emit KiwiTokenRegistry.TokenAdded(_token, CURATOR, from);
        _add(_token);
        assertEq(_registry.verifiedFrom(_token), from);
        assertEq(_registry.count(), 1);
        assertFalse(_registry.isVerified(_token));
        vm.warp(from - 1);
        assertFalse(_registry.isVerified(_token));
        vm.warp(from);
        assertTrue(_registry.isVerified(_token));
    }

    function test_RemovingWorksAtOnce() public {
        _add(_token);
        skip(1 days);
        vm.expectEmit(address(_registry));
        emit KiwiTokenRegistry.TokenRemoved(_token, CURATOR);
        _remove(_token);
        assertFalse(_registry.isVerified(_token));
        assertEq(_registry.verifiedFrom(_token), 0);
        assertEq(_registry.count(), 0);
        // Whoever comes back waits again.
        _add(_token);
        assertFalse(_registry.isVerified(_token));
    }

    /// Somebody has stolen the key of a curator, and adds a token of their own.
    function test_AStolenKeyHasNoEffectIfItIsNoticedWithinADay() public {
        _add(_token);
        skip(23 hours);
        vm.prank(ADMIN);
        _registry.grantRole(_role, ADMIN);
        vm.startPrank(ADMIN);
        _registry.revokeRole(_role, CURATOR);
        _registry.remove(_token);
        vm.stopPrank();
        skip(30 days);
        assertFalse(_registry.isVerified(_token));
        _expectNoCurator(CURATOR);
        _add(_token);
    }

    function test_OnlyCuratorsChangeTheList() public {
        _add(_token);
        // The admin chooses the curators, and is not one of them.
        address[2] memory others = [STRANGER, ADMIN];
        for (uint256 i = 0; i < others.length; ++i) {
            vm.startPrank(others[i]);
            _expectNoCurator(others[i]);
            _registry.add(address(this));
            _expectNoCurator(others[i]);
            _registry.remove(_token);
            vm.stopPrank();
        }
    }

    function test_OnlyTheAdminChoosesCurators() public {
        address[2] memory others = [STRANGER, CURATOR];
        for (uint256 i = 0; i < others.length; ++i) {
            vm.expectRevert(
                abi.encodeWithSelector(
                    IAccessControl.AccessControlUnauthorizedAccount.selector, others[i], _registry.DEFAULT_ADMIN_ROLE()
                )
            );
            vm.prank(others[i]);
            _registry.grantRole(_role, others[i]);
        }
    }

    function test_TheAdministrationTakesThreeDaysToHandOver() public {
        address next = makeAddr("next");
        vm.prank(ADMIN);
        _registry.beginDefaultAdminTransfer(next);
        uint256 readyAt = vm.getBlockTimestamp() + 3 days;
        vm.warp(readyAt);
        vm.startPrank(next);
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControlDefaultAdminRules.AccessControlEnforcedDefaultAdminDelay.selector, readyAt
            )
        );
        _registry.acceptDefaultAdminTransfer();
        skip(1);
        _registry.acceptDefaultAdminTransfer();
        assertEq(_registry.defaultAdmin(), next);
    }

    function test_RefusesWhatIsNoToken() public {
        address[3] memory others = [address(0), STRANGER, address(new App())];
        for (uint256 i = 0; i < others.length; ++i) {
            vm.expectRevert(abi.encodeWithSelector(KiwiTokenRegistry.NotAToken.selector, others[i]));
            _add(others[i]);
        }
    }

    function test_ATokenIsOnTheListOnce() public {
        vm.expectRevert(abi.encodeWithSelector(KiwiTokenRegistry.NotListed.selector, _token));
        _remove(_token);
        _add(_token);
        skip(1 days);
        // Adding it again must not start the waiting time again, and must not shorten it either.
        vm.expectRevert(abi.encodeWithSelector(KiwiTokenRegistry.AlreadyListed.selector, _token));
        _add(_token);
        assertTrue(_registry.isVerified(_token));
    }

    function test_ShowsTheListInParts() public {
        address[] memory all = new address[](5);
        for (uint256 i = 0; i < all.length; ++i) {
            all[i] = address(new TestToken());
            _add(all[i]);
            if (i == 2) skip(1 days);
        }
        (address[] memory tokens, bool[] memory isNow) = _registry.list(0, type(uint256).max);
        assertEq(tokens, all);
        for (uint256 i = 0; i < all.length; ++i) {
            assertEq(isNow[i], i <= 2);
        }
        (tokens, isNow) = _registry.list(2, 4);
        assertEq(tokens.length, 2);
        assertEq(tokens[0], all[2]);
        assertEq(tokens[1], all[3]);
        assertTrue(isNow[0]);
        assertFalse(isNow[1]);
        (tokens,) = _registry.list(5, 9);
        assertEq(tokens.length, 0);
    }

    function test_NeedsAnAdmin() public {
        vm.expectRevert(
            abi.encodeWithSelector(
                IAccessControlDefaultAdminRules.AccessControlInvalidDefaultAdmin.selector, address(0)
            )
        );
        new KiwiTokenRegistry(address(0), new address[](0));
    }

    function _add(address token) private {
        if (token != address(this)) vm.prank(CURATOR);
        _registry.add(token);
    }

    function _remove(address token) private {
        vm.prank(CURATOR);
        _registry.remove(token);
    }

    function _expectNoCurator(address person) private {
        vm.expectRevert(abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, person, _role));
    }
}
