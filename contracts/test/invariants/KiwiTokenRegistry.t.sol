// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";

import {KiwiTokenRegistry} from "../../src/KiwiTokenRegistry.sol";
import {TestToken} from "../helpers/Tokens.sol";

/// @notice Curators and strangers add and remove tokens in any order.
contract KiwiTokenRegistryHandler is Test {
    KiwiTokenRegistry public registry;
    address[6] public tokens;
    /// When a token was added, or zero.
    mapping(address token => uint256) public addedAt;

    constructor() {
        vm.warp(1_800_000_000);
        address[] memory curators = new address[](2);
        (curators[0], curators[1]) = (_person(0), _person(1));
        registry = new KiwiTokenRegistry(address(this), curators);
        for (uint256 i = 0; i < tokens.length; ++i) {
            tokens[i] = address(new TestToken());
        }
    }

    function add(uint256 person, uint256 which) external {
        address token = tokens[which % tokens.length];
        bool isPossible = person % 3 != 2 && addedAt[token] == 0;
        vm.prank(_person(person));
        try registry.add(token) {
            assertTrue(isPossible);
            addedAt[token] = vm.getBlockTimestamp();
        } catch {
            assertFalse(isPossible);
        }
    }

    function remove(uint256 person, uint256 which) external {
        address token = tokens[which % tokens.length];
        bool isPossible = person % 3 != 2 && addedAt[token] != 0;
        vm.prank(_person(person));
        try registry.remove(token) {
            assertTrue(isPossible);
            addedAt[token] = 0;
        } catch {
            assertFalse(isPossible);
        }
    }

    function wait(uint256 time) external {
        skip(bound(time, 1, 1 days));
    }

    /// The third person is no curator.
    function _person(uint256 which) private pure returns (address) {
        return address(uint160(1000 + which % 3));
    }
}

contract KiwiTokenRegistryInvariants is Test {
    KiwiTokenRegistryHandler private _handler;
    KiwiTokenRegistry private _registry;

    function setUp() public {
        _handler = new KiwiTokenRegistryHandler();
        _registry = _handler.registry();
        targetContract(address(_handler));
        bytes4[] memory selectors = new bytes4[](3);
        selectors[0] = KiwiTokenRegistryHandler.add.selector;
        selectors[1] = KiwiTokenRegistryHandler.remove.selector;
        selectors[2] = KiwiTokenRegistryHandler.wait.selector;
        targetSelector(FuzzSelector(address(_handler), selectors));
    }

    function invariant_ATokenCountsAfterADayOnTheList() public view {
        uint256 listed = 0;
        for (uint256 i = 0; i < 6; ++i) {
            address token = _handler.tokens(i);
            uint256 since = _handler.addedAt(token);
            if (since != 0) ++listed;
            assertEq(_registry.isVerified(token), since != 0 && vm.getBlockTimestamp() >= since + 1 days);
        }
        assertEq(_registry.count(), listed);
        (address[] memory tokens, bool[] memory isNow) = _registry.list(0, 6);
        assertEq(tokens.length, listed);
        for (uint256 i = 0; i < listed; ++i) {
            assertNotEq(_handler.addedAt(tokens[i]), 0);
            assertEq(isNow[i], _registry.isVerified(tokens[i]));
        }
    }
}
