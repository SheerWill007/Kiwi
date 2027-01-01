// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {Time} from "@openzeppelin/contracts/utils/types/Time.sol";

/// @notice Lets people whom the owner trusts give an account a new owner, if the key was lost or stolen. This is a part
/// of `KiwiAccount`, in a contract of its own so that it can be read and checked alone.
///
/// 1. Guardians say who should be the new owner. If enough of them name the same address, a recovery starts.
/// 2. It waits for seven days. During that time the owner can cancel it.
/// 3. The new owner finishes it. This also proves that the new key works.
///
/// A thief with the owner's key could cancel, too. Therefore a recovery is final once every guardian supports it: nobody
/// can cancel it, and nothing leaves the account until it is over. An owner who wants to keep the last word sets the
/// threshold to the number of guardians. Then no recovery is ever final.
abstract contract KiwiRecoveryModule {
    using SafeCast for uint256;

    struct Vote {
        address newOwner;
        uint48 castAt;
    }

    struct Recovery {
        address newOwner;
        uint48 readyAt;
        bool isFinal;
    }

    uint256 public constant MAX_GUARDIANS = 10;

    uint48 public constant RECOVERY_DELAY = 7 days;

    /// @notice How long a vote can help to start a recovery, and how much time the new owner has to finish it. Without
    /// this, a vote or a recovery that everybody has forgotten could surprise the owner years later.
    uint48 public constant RECOVERY_LIFETIME = 30 days;

    /// @dev These two are small, so that they share a storage slot with the address of the owner. New slots are expensive.
    uint8 private _guardianCount;
    uint8 private _threshold;
    address[MAX_GUARDIANS] private _guardians;
    mapping(address guardian => Vote) private _votes;
    Recovery private _recovery;

    event GuardiansChanged(address[] guardians, uint256 threshold);
    event RecoverySupported(address indexed guardian, address indexed newOwner);
    event SupportWithdrawn(address indexed guardian);
    event RecoveryStarted(address indexed newOwner, uint256 readyAt);
    event RecoveryFinalityChanged(address indexed newOwner, bool isFinal);
    /// @notice The owner has cancelled it, or it has lost its support.
    event RecoveryStopped(address indexed newOwner);
    event RecoveryFinished(address indexed newOwner);

    error NotAllowed(address caller);
    error BadOwner(address newOwner);
    error BadGuardian(address guardian);
    error BadThreshold(uint256 guardians, uint256 threshold);
    error NoSupport(address guardian);
    error NoRecovery();
    error RecoveryIsFinal();
    error TooEarly(uint256 readyAt);
    error TooLate(uint256 endedAt);

    function owner() public view virtual returns (address);

    /// @dev Fails unless the owner makes this call, directly or through the EntryPoint.
    function _authorizeOwner() internal virtual;

    /// @dev Fails unless the account itself makes this call, after the waiting time.
    function _authorizeSelf() internal view virtual;

    function _changeOwner(address newOwner) internal virtual;

    // ------------------------------------------------------------------ guardians

    /// @notice Replaces all guardians. Votes and a recovery under way end with that.
    /// @param threshold how many have to agree: more than half of them, so that two groups cannot disagree
    function setGuardians(address[] calldata newGuardians, uint256 threshold) external {
        _authorizeSelf();
        _setGuardians(newGuardians, threshold);
    }

    function guardians() external view returns (address[] memory list, uint256 threshold) {
        list = new address[](_guardianCount);
        for (uint256 i = 0; i < list.length; ++i) {
            list[i] = _guardians[i];
        }
        threshold = _threshold;
    }

    function isGuardian(address person) public view returns (bool) {
        for (uint256 i = 0; i < _guardianCount; ++i) {
            if (_guardians[i] == person) return true;
        }
        return false;
    }

    function _setGuardians(address[] calldata newGuardians, uint256 threshold) internal {
        uint256 count = newGuardians.length;
        bool isPossible = count == 0 ? threshold == 0 : threshold <= count && 2 * threshold > count;
        if (count > MAX_GUARDIANS || !isPossible) revert BadThreshold(count, threshold);

        if (_recovery.newOwner != address(0)) emit RecoveryStopped(_recovery.newOwner);
        _forgetRecovery();

        // Only as many as this number says are guardians. What is stored behind them does not matter.
        _guardianCount = 0;
        for (uint256 i = 0; i < count; ++i) {
            address guardian = newGuardians[i];
            // A thief with the owner's key must not have a vote. One missing vote is enough to cancel a recovery.
            bool isAllowed = guardian != address(0) && guardian != address(this) && guardian != owner();
            if (!isAllowed || isGuardian(guardian)) revert BadGuardian(guardian);
            _guardians[i] = guardian;
            _guardianCount = (i + 1).toUint8();
        }
        _threshold = threshold.toUint8();
        emit GuardiansChanged(newGuardians, threshold);
    }

    // ------------------------------------------------------------------ recovery

    function supportRecovery(address newOwner) external {
        if (!isGuardian(msg.sender)) revert NotAllowed(msg.sender);
        _checkNewOwner(newOwner);
        _votes[msg.sender] = Vote({newOwner: newOwner, castAt: Time.timestamp()});
        emit RecoverySupported(msg.sender, newOwner);
        _review(newOwner);
    }

    function withdrawSupport() external {
        if (_votes[msg.sender].newOwner == address(0)) revert NoSupport(msg.sender);
        delete _votes[msg.sender];
        emit SupportWithdrawn(msg.sender);
        _review(address(0));
    }

    /// @notice Votes stay. If the last guardian joins later, a final recovery starts, and a thief cannot prevent that.
    function cancelRecovery() external {
        _authorizeOwner();
        Recovery memory current = _recovery;
        if (current.newOwner == address(0)) revert NoRecovery();
        // If nobody finishes a final recovery in time, it must not hold the account for ever.
        if (current.isFinal && block.timestamp <= _endOf(current.readyAt)) revert RecoveryIsFinal();
        delete _recovery;
        emit RecoveryStopped(current.newOwner);
    }

    function finishRecovery() external {
        Recovery memory current = _recovery;
        if (msg.sender != current.newOwner) revert NotAllowed(msg.sender);
        if (block.timestamp < current.readyAt) revert TooEarly(current.readyAt);
        if (block.timestamp > _endOf(current.readyAt)) revert TooLate(_endOf(current.readyAt));
        _forgetRecovery();
        emit RecoveryFinished(msg.sender);
        _changeOwner(msg.sender);
    }

    /// @return newOwner zero if there is no recovery
    /// @return readyAt from when on the new owner can finish it
    /// @return isFinal whether every guardian supports it
    function recovery() external view returns (address newOwner, uint256 readyAt, bool isFinal) {
        Recovery memory current = _recovery;
        return (current.newOwner, current.readyAt, current.isFinal);
    }

    /// @return newOwner zero if this guardian supports nobody
    /// @return castAt when they said so
    function voteOf(address guardian) external view returns (address newOwner, uint256 castAt) {
        Vote memory vote = _votes[guardian];
        return (vote.newOwner, vote.castAt);
    }

    /// @dev While this is true, nothing may leave the account.
    function _isFrozen() internal view returns (bool) {
        return _recovery.isFinal;
    }

    function _checkNewOwner(address newOwner) internal view {
        bool isAllowed = newOwner != address(0) && newOwner != address(this) && newOwner != owner();
        if (!isAllowed || isGuardian(newOwner)) revert BadOwner(newOwner);
    }

    /// @dev Compares the recovery with the votes after one of them has changed. There is never more than one address
    /// with enough votes, because that takes more than half of the guardians.
    /// @param candidate for whom somebody has just voted, or zero
    function _review(address candidate) private {
        Recovery storage current = _recovery;
        address newOwner = current.newOwner;
        if (newOwner != address(0)) {
            // A vote that has helped to start it does not expire while it waits.
            (bool isEnough, bool isFinal) = _support(newOwner, current.readyAt - RECOVERY_DELAY);
            // If nobody has finished it in time, it must not be in the way of a new one.
            if (isEnough && block.timestamp <= _endOf(current.readyAt)) {
                if (isFinal != current.isFinal) {
                    current.isFinal = isFinal;
                    emit RecoveryFinalityChanged(newOwner, isFinal);
                }
                return;
            }
            delete _recovery;
            emit RecoveryStopped(newOwner);
        }
        if (candidate != address(0)) {
            (bool isEnough, bool isFinal) = _support(candidate, block.timestamp);
            if (!isEnough) return;
            uint48 readyAt = Time.timestamp() + RECOVERY_DELAY;
            _recovery = Recovery({newOwner: candidate, readyAt: readyAt, isFinal: isFinal});
            emit RecoveryStarted(candidate, readyAt);
            if (isFinal) emit RecoveryFinalityChanged(candidate, true);
        }
    }

    /// @param moment when the votes must not have been too old
    function _support(address newOwner, uint256 moment) private view returns (bool isEnough, bool isFinal) {
        uint256 count = _guardianCount;
        uint256 votes = 0;
        for (uint256 i = 0; i < count; ++i) {
            Vote memory vote = _votes[_guardians[i]];
            if (vote.newOwner == newOwner && moment <= vote.castAt + RECOVERY_LIFETIME) ++votes;
        }
        isEnough = votes >= _threshold;
        isFinal = votes == count && count > _threshold;
    }

    function _forgetRecovery() private {
        delete _recovery;
        for (uint256 i = 0; i < _guardianCount; ++i) {
            delete _votes[_guardians[i]];
        }
    }

    /// @return the last moment at which the new owner can finish a recovery
    function _endOf(uint256 readyAt) private pure returns (uint256) {
        return readyAt + RECOVERY_LIFETIME;
    }
}
