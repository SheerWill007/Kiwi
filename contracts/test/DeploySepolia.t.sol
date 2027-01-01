// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {DeploySepolia} from "../script/DeploySepolia.s.sol";
import {WithEntryPoint} from "./helpers/WithEntryPoint.sol";

contract DeploySepoliaTest is WithEntryPoint {
    DeploySepolia private _script;

    function setUp() public {
        _script = new DeploySepolia();
    }

    function testFuzz_WorksOnNoOtherNetwork(uint64 chainId) public {
        vm.assume(chainId != 11_155_111);
        vm.chainId(chainId);
        vm.expectRevert(abi.encodeWithSelector(DeploySepolia.OnlyForSepolia.selector, chainId));
        _script.deploy(new address[](0), 0, address(0), new address[](0));
    }

    function test_PutsEverythingInPlace() public {
        vm.chainId(11_155_111);
        address[] memory members = new address[](3);
        (members[0], members[1], members[2]) = (makeAddr("anna"), makeAddr("ben"), makeAddr("cara"));
        address[] memory curators = new address[](1);
        curators[0] = makeAddr("curator");
        DeploySepolia.Result memory result = _script.deploy(members, 2, address(0), curators);

        assertEq(result.factory.IMPLEMENTATION().FACTORY(), address(result.factory));
        assertEq(address(result.factory.IMPLEMENTATION().entryPoint()), address(ENTRY_POINT));
        (address[] memory found, uint256 threshold) = result.multisig.members();
        assertEq(found, members);
        assertEq(threshold, 2);
        assertEq(result.registry.defaultAdmin(), address(result.multisig));
        assertTrue(result.registry.hasRole(result.registry.CURATOR_ROLE(), curators[0]));

        // Again: it finds everything, and creates nothing.
        DeploySepolia.Result memory again = _script.deploy(members, 2, address(0), curators);
        assertEq(address(again.factory), address(result.factory));
        assertEq(address(again.multisig), address(result.multisig));
        assertEq(address(again.registry), address(result.registry));
    }

    function test_WithoutSettingsTheSenderLooksAfterTheRegistry() public {
        vm.chainId(11_155_111);
        DeploySepolia.Result memory result = _script.deploy(new address[](0), 1, address(0), new address[](0));
        assertEq(address(result.multisig), address(0));
        assertEq(result.registry.defaultAdmin(), address(this));
        assertTrue(result.registry.hasRole(result.registry.CURATOR_ROLE(), address(this)));
    }

    function test_AnotherAdminCanLookAfterTheRegistry() public {
        vm.chainId(11_155_111);
        address admin = makeAddr("admin");
        assertEq(_script.deploy(new address[](0), 1, admin, new address[](0)).registry.defaultAdmin(), admin);
    }
}
