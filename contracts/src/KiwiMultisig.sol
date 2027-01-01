// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {ERC721Holder} from "@openzeppelin/contracts/token/ERC721/utils/ERC721Holder.sol";
import {ERC1155Holder} from "@openzeppelin/contracts/token/ERC1155/utils/ERC1155Holder.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {Time} from "@openzeppelin/contracts/utils/types/Time.sol";

import {Call, Calls} from "./Calls.sol";

/// @title An account that needs several members to agree
/// @notice A member proposes calls, others approve them, and with enough approvals a member executes them. Nobody has
/// audited it. Do not use it with real money.
///
/// Every approval is a transaction. That costs a fee, but nobody has to collect signatures, no server is needed, and
/// everybody can see who has approved what. It can own a `KiwiAccount`, be a guardian of one, or look after the
/// `KiwiTokenRegistry`.
contract KiwiMultisig is ReentrancyGuardTransient, ERC721Holder, ERC1155Holder {
    using SafeCast for uint256;

    struct Proposal {
        uint48 expiresAt;
        /// From which members it is. Zero if there is no such proposal, or if it was executed.
        uint48 era;
        /// One bit for each member. So an approval needs no new storage, which would be expensive.
        uint32 approvals;
    }

    uint256 public constant MAX_MEMBERS = 20;

    /// @notice How long a proposal can be approved and executed.
    uint48 public constant LIFETIME = 30 days;

    address[] private _members;
    uint8 private _threshold;

    /// @dev Counts how often the members or the threshold were set. A change ends all open proposals.
    uint48 private _era;
    uint64 private _nextNonce;

    mapping(bytes32 id => Proposal) private _proposals;

    event MembersChanged(address[] members, uint256 threshold);
    event Proposed(bytes32 indexed id, address indexed member, uint256 nonce, Call[] calls, uint256 expiresAt);
    event Approved(bytes32 indexed id, address indexed member);
    event ApprovalWithdrawn(bytes32 indexed id, address indexed member);
    event Executed(bytes32 indexed id, address indexed member);

    error NotAllowed(address caller);
    error BadMember(address member);
    error BadThreshold(uint256 members, uint256 threshold);
    /// @notice There is no such proposal, it was executed, or the members have changed since.
    error NotOpen(bytes32 id);
    error Expired(uint256 expiresAt);
    error AlreadyApproved(address member);
    error NotApproved(address member);
    error NotEnoughApprovals(uint256 approvals, uint256 threshold);

    constructor(address[] memory newMembers, uint256 threshold) {
        _setMembers(newMembers, threshold);
    }

    receive() external payable {}

    /// @notice Proposes calls, and approves them for the one who proposes them.
    /// @return id depends on the calls. So whoever approves an id approves exactly these calls, whatever happens to the
    /// order of transactions.
    /// @return nonce is needed to execute them
    function propose(Call[] calldata calls) external returns (bytes32 id, uint256 nonce) {
        uint32 bit = _bitOfCaller();
        nonce = _nextNonce++;
        id = idOf(nonce, calls);
        uint48 expiresAt = Time.timestamp() + LIFETIME;
        _proposals[id] = Proposal({expiresAt: expiresAt, era: _era, approvals: bit});
        emit Proposed(id, msg.sender, nonce, calls, expiresAt);
        emit Approved(id, msg.sender);
    }

    function approve(bytes32 id) external {
        uint32 bit = _bitOfCaller();
        Proposal storage current = _open(id);
        if (current.approvals & bit != 0) revert AlreadyApproved(msg.sender);
        current.approvals |= bit;
        emit Approved(id, msg.sender);
    }

    function withdrawApproval(bytes32 id) external {
        uint32 bit = _bitOfCaller();
        Proposal storage current = _open(id);
        if (current.approvals & bit == 0) revert NotApproved(msg.sender);
        current.approvals ^= bit;
        emit ApprovalWithdrawn(id, msg.sender);
    }

    function execute(uint256 nonce, Call[] calldata calls) external nonReentrant {
        _bitOfCaller();
        bytes32 id = idOf(nonce, calls);
        uint256 approvals = _count(_open(id).approvals);
        if (approvals < _threshold) revert NotEnoughApprovals(approvals, _threshold);
        delete _proposals[id];
        emit Executed(id, msg.sender);
        Calls.run(calls);
    }

    /// @notice Replaces all members. Only the multisig itself can do this, so it needs a proposal.
    function setMembers(address[] calldata newMembers, uint256 threshold) external {
        if (msg.sender != address(this)) revert NotAllowed(msg.sender);
        _setMembers(newMembers, threshold);
    }

    function members() external view returns (address[] memory list, uint256 threshold) {
        return (_members, _threshold);
    }

    function isMember(address person) public view returns (bool) {
        return _bitOf(person) != 0;
    }

    /// @return expiresAt zero if there is no such proposal, if it was executed, or if the members have changed since
    /// @return approvals how many members agree
    function proposal(bytes32 id) external view returns (uint256 expiresAt, uint256 approvals) {
        Proposal memory current = _proposals[id];
        if (current.era == _era) return (current.expiresAt, _count(current.approvals));
    }

    function hasApproved(bytes32 id, address member) external view returns (bool) {
        Proposal memory current = _proposals[id];
        return current.era == _era && current.approvals & _bitOf(member) != 0;
    }

    function idOf(uint256 nonce, Call[] calldata calls) public view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), nonce, calls));
    }

    /// @dev Fails unless a member makes this call.
    function _bitOfCaller() private view returns (uint32 bit) {
        bit = _bitOf(msg.sender);
        if (bit == 0) revert NotAllowed(msg.sender);
    }

    /// @return zero if this is no member
    function _bitOf(address person) private view returns (uint32) {
        uint256 count = _members.length;
        for (uint256 i = 0; i < count; ++i) {
            if (_members[i] == person) return (1 << i).toUint32();
        }
        return 0;
    }

    function _count(uint32 approvals) private pure returns (uint256 count) {
        // Each round clears the lowest bit that is set.
        for (; approvals != 0; approvals &= approvals - 1) {
            ++count;
        }
    }

    function _open(bytes32 id) private view returns (Proposal storage current) {
        current = _proposals[id];
        if (current.era != _era) revert NotOpen(id);
        if (block.timestamp > current.expiresAt) revert Expired(current.expiresAt);
    }

    function _setMembers(address[] memory newMembers, uint256 threshold) private {
        uint256 count = newMembers.length;
        if (count > MAX_MEMBERS || threshold == 0 || threshold > count) revert BadThreshold(count, threshold);
        ++_era;
        delete _members;
        for (uint256 i = 0; i < count; ++i) {
            address member = newMembers[i];
            bool isAllowed = member != address(0) && member != address(this);
            if (!isAllowed || isMember(member)) revert BadMember(member);
            _members.push(member);
        }
        _threshold = threshold.toUint8();
        emit MembersChanged(newMembers, threshold);
    }
}
