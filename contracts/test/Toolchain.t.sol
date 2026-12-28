// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {ERC4337Utils} from "@openzeppelin/contracts/account/utils/ERC4337Utils.sol";
import {Test} from "forge-std/Test.sol";

/// @notice There are no contracts yet. This proves the pinned compiler and libraries work together.
contract ToolchainTest is Test {
    /// @dev Phase 10 relies on the official ERC-4337 EntryPoint. A dependency update that changed
    /// these addresses would point accounts at someone else's contract.
    function test_EntryPointAddressesAreTheOfficialOnes() public pure {
        assertEq(address(ERC4337Utils.ENTRYPOINT_V07), 0x0000000071727De22E5E9d8BAf0edAc6f37da032);
        assertEq(address(ERC4337Utils.ENTRYPOINT_V08), 0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108);
        assertEq(address(ERC4337Utils.ENTRYPOINT_V09), 0x433709009B8330FDa32311DF1C2AFA402eD8D009);
    }
}
