// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {Time} from "@openzeppelin/contracts/utils/types/Time.sol";

/// @notice How much may leave an account at once, for each asset. This is a part of `KiwiAccount`.
///
/// A limit works like a bucket. It can be used up at once, and it fills again evenly within a day. So between two
/// moments, never more leaves than the limit itself plus what has flowed back in between. An asset without a limit
/// has the limit zero.
abstract contract SpendingLimits {
    using SafeCast for uint256;

    struct Limit {
        uint104 perDay;
        /// What was left at `updatedAt`.
        uint104 left;
        uint48 updatedAt;
    }

    /// @notice Stands for the currency of the network (ERC-7528).
    address public constant NATIVE = 0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE;

    /// @notice Stands for what the account pays for network fees. They need a limit of their own: whoever has the key
    /// can choose any price for the gas, and collect it as well.
    address public constant FEES = address(0);

    mapping(address asset => Limit) private _limits;

    /// @dev Fees that were paid since `updatedAt`. They wait here for the next look at the clock, see `_takeFees`. It is
    /// small, so that it shares a storage slot with what `KiwiAccount` puts next to it. New slots are expensive.
    uint104 private _feesTaken;

    event LimitChanged(address indexed asset, uint256 perDay);

    error OverLimit(address asset, uint256 amount, uint256 left);

    /// @return perDay the limit
    /// @return left how much of it can be used now
    function limitOf(address asset) public view returns (uint256 perDay, uint256 left) {
        Limit storage limit = _limits[asset];
        perDay = limit.perDay;
        // `updatedAt` is zero until the first use. Then the bucket is full.
        uint256 back = perDay * (block.timestamp - limit.updatedAt) / 1 days;
        left = Math.min(perDay, limit.left + back);
        if (asset == FEES) left -= _feesTaken;
    }

    /// @dev Sets a limit for a new account. It starts full. Bundlers do not allow a look at the clock here.
    function _openLimit(address asset, uint104 perDay) internal {
        _limits[asset] = Limit({perDay: perDay, left: perDay, updatedAt: 0});
        emit LimitChanged(asset, perDay);
    }

    /// @dev A higher limit gives the difference at once. A lower one takes away what is above it.
    function _changeLimit(address asset, uint104 perDay) internal {
        (uint256 before, uint256 left) = limitOf(asset);
        _store(asset, perDay, perDay > before ? left + (perDay - before) : Math.min(left, perDay));
        emit LimitChanged(asset, perDay);
    }

    function _spend(address asset, uint256 amount) internal {
        (uint256 perDay, uint256 left) = limitOf(asset);
        if (amount > left) revert OverLimit(asset, amount, left);
        _store(asset, perDay, left - amount);
    }

    /// @dev Counts a fee while the account checks an operation. Bundlers do not allow a look at the clock there, so what
    /// has flowed back since the last time does not count yet. `_settleFees` makes up for that, usually a moment later
    /// when the operation runs. If it fails, the next one does it. Until then less may be left than there could be, and
    /// never more.
    function _takeFees(uint256 amount) internal {
        uint256 taken = _feesTaken + amount;
        uint256 left = _limits[FEES].left;
        if (taken > left) revert OverLimit(FEES, taken, left);
        _feesTaken = taken.toUint104();
    }

    function _settleFees() internal {
        (uint256 perDay, uint256 left) = limitOf(FEES);
        if (perDay != 0) {
            _store(FEES, perDay, left);
            _feesTaken = 0;
        }
    }

    function _store(address asset, uint256 perDay, uint256 left) private {
        _limits[asset] = Limit({perDay: perDay.toUint104(), left: left.toUint104(), updatedAt: Time.timestamp()});
    }
}
