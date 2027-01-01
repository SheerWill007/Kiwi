// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Address} from "@openzeppelin/contracts/utils/Address.sol";

struct Call {
    address target;
    uint256 value;
    bytes data;
}

/// @notice Makes several calls, one after the other. If one of them fails, all are undone.
library Calls {
    function run(Call[] calldata calls) internal {
        for (uint256 i = 0; i < calls.length; ++i) {
            Call calldata call = calls[i];
            if (call.data.length == 0) {
                Address.sendValue(payable(call.target), call.value);
            } else {
                // Fails if there is no contract at the address. Otherwise a mistyped address would look like success. The
                // answer does not matter here.
                // slither-disable-next-line unused-return
                Address.functionCallWithValue(call.target, call.data, call.value);
            }
        }
    }
}
