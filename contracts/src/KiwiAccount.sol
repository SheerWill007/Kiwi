// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Account, PackedUserOperation} from "@openzeppelin/contracts/account/Account.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ERC721Holder} from "@openzeppelin/contracts/token/ERC721/utils/ERC721Holder.sol";
import {ERC1155Holder} from "@openzeppelin/contracts/token/ERC1155/utils/ERC1155Holder.sol";
import {Address} from "@openzeppelin/contracts/utils/Address.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {SignerECDSA} from "@openzeppelin/contracts/utils/cryptography/signers/SignerECDSA.sol";
import {Time} from "@openzeppelin/contracts/utils/types/Time.sol";

import {Call, Calls} from "./Calls.sol";
import {KiwiRecoveryModule} from "./KiwiRecoveryModule.sol";
import {SpendingLimits} from "./SpendingLimits.sol";

/// @title An account for savings that a stolen key cannot empty at once
/// @notice An ERC-4337 account with one owner. Nobody has audited it. Do not use it with real money.
///
/// - The owner can `pay` within the limits at once.
/// - Everything else takes three days: `announce`, wait, `execute`. This includes larger payments, permissions for
///   others, NFTs, calls to apps and changes to this account. The owner can `cancel` in the meantime.
/// - What makes the account safer, such as a lower limit, always works at once.
/// - Guardians can give the account a new owner, see `KiwiRecoveryModule`.
///
/// The owner acts with a signature through the official EntryPoint, or calls the account directly. The second way needs
/// no bundler, and it is the only one for an owner that is a contract.
///
/// The account cannot sign messages for apps (ERC-1271). Such a signature can move tokens, and the account could not see
/// what it is for. It cannot be upgraded either, because an upgrade would be a way around the limits.
contract KiwiAccount is
    Account,
    SignerECDSA,
    KiwiRecoveryModule,
    SpendingLimits,
    ReentrancyGuardTransient,
    ERC721Holder,
    ERC1155Holder
{
    using SafeERC20 for IERC20;

    struct AssetLimit {
        address asset;
        uint104 perDay;
    }

    struct Setup {
        address owner;
        AssetLimit[] limits;
        address[] guardians;
        uint256 threshold;
    }

    struct Payment {
        address asset;
        address to;
        uint256 amount;
    }

    struct Offer {
        address newOwner;
        uint48 endsAt;
    }

    /// @notice How long an announcement waits.
    uint48 public constant DELAY = 3 days;

    /// @notice How long it can be used after that. So a forgotten one does not lie around for a thief.
    uint48 public constant LIFETIME = 14 days;

    address public immutable FACTORY;

    /// @dev A part of every id. A new number ends all earlier announcements.
    uint48 private _era;

    mapping(bytes32 id => uint256) private _readyAt;

    Offer private _offer;

    event Paid(address indexed asset, address indexed to, uint256 amount);
    event Announced(bytes32 indexed id, Call[] calls, uint256 readyAt);
    event Cancelled(bytes32 indexed id);
    event AllCancelled();
    event Executed(bytes32 indexed id);
    event OwnershipOffered(address indexed newOwner);
    event OwnerChanged(address indexed oldOwner, address indexed newOwner);

    error BadRecipient(address to);
    error NothingToPay();
    error TookTooMuch(address token);
    error NotAnnounced(bytes32 id);
    error NotLower(uint256 perDay);
    error Frozen();

    modifier byOwner() {
        _authorizeOwner();
        _;
    }

    /// @dev Nothing may leave while every guardian wants to replace the owner.
    modifier whenNotFrozen() {
        if (_isFrozen()) revert Frozen();
        _;
    }

    /// @dev This contract only holds the code. Every account is a copy that points to it.
    constructor() SignerECDSA(address(0)) {
        FACTORY = msg.sender;
    }

    /// @dev Works once, because an account never loses its owner again. Only the factory may do it. Otherwise anybody
    /// could take over an ordinary address that points to this code (EIP-7702).
    function initialize(Setup calldata setup) external {
        if (msg.sender != FACTORY || owner() != address(0)) revert NotAllowed(msg.sender);
        _changeOwner(setup.owner);
        for (uint256 i = 0; i < setup.limits.length; ++i) {
            _openLimit(setup.limits[i].asset, setup.limits[i].perDay);
        }
        _setGuardians(setup.guardians, setup.threshold);
    }

    // ------------------------------------------------------------------ at once, within the limits

    /// @notice Pays the network's currency or tokens at once, as far as the limits allow it.
    function pay(Payment[] calldata payments) external nonReentrant byOwner whenNotFrozen {
        // Everything is counted before anything moves.
        for (uint256 i = 0; i < payments.length; ++i) {
            Payment calldata payment = payments[i];
            address to = payment.to;
            if (to == address(0) || to == address(this) || to == payment.asset) revert BadRecipient(to);
            // Zero fits into every limit, also into one that does not exist. But for some old NFTs, it is the number of
            // an item: their `transfer` looks the same as that of a token.
            if (payment.amount == 0) revert NothingToPay();
            _spend(payment.asset, payment.amount);
            emit Paid(payment.asset, to, payment.amount);
        }
        for (uint256 i = 0; i < payments.length; ++i) {
            Payment calldata payment = payments[i];
            if (payment.asset == NATIVE) {
                // The owner chooses the recipient. That is what a payment is.
                // forge-lint: disable-next-line(arbitrary-send-eth)
                Address.sendValue(payable(payment.to), payment.amount);
            } else {
                _sendToken(IERC20(payment.asset), payment.to, payment.amount);
            }
        }
    }

    function lowerLimit(address asset, uint104 perDay) external byOwner {
        (uint256 current,) = limitOf(asset);
        if (perDay >= current) revert NotLower(current);
        _changeLimit(asset, perDay);
    }

    // ------------------------------------------------------------------ everything else, after waiting

    /// @notice Announces calls. If they are announced already, the waiting time starts again.
    function announce(Call[] calldata calls) external byOwner returns (bytes32 id) {
        id = idOf(calls);
        uint256 readyAt = block.timestamp + DELAY;
        _readyAt[id] = readyAt;
        emit Announced(id, calls, readyAt);
    }

    function cancel(bytes32 id) external byOwner {
        if (_readyAt[id] == 0) revert NotAnnounced(id);
        delete _readyAt[id];
        emit Cancelled(id);
    }

    /// @notice Cancels everything at once. So a thief cannot hide one announcement among a thousand.
    function cancelAll() external byOwner {
        ++_era;
        emit AllCancelled();
    }

    function execute(Call[] calldata calls) external nonReentrant byOwner whenNotFrozen {
        bytes32 id = idOf(calls);
        uint256 readyAt = _readyAt[id];
        if (readyAt == 0) revert NotAnnounced(id);
        if (block.timestamp < readyAt) revert TooEarly(readyAt);
        if (block.timestamp > readyAt + LIFETIME) revert TooLate(readyAt + LIFETIME);
        delete _readyAt[id];
        emit Executed(id);
        Calls.run(calls);
    }

    function idOf(Call[] calldata calls) public view returns (bytes32) {
        return keccak256(abi.encode(_era, calls));
    }

    /// @return readyAt from when on the calls can be executed, or zero if they are not announced
    function announcement(bytes32 id) external view returns (uint256 readyAt) {
        return _readyAt[id];
    }

    /// @notice Needs an announcement, like the next one.
    function setLimit(address asset, uint104 perDay) external {
        _authorizeSelf();
        _changeLimit(asset, perDay);
    }

    /// @notice The new owner has to accept. So a mistyped address cannot lock everybody out.
    function offerOwnership(address newOwner) external {
        _authorizeSelf();
        _checkNewOwner(newOwner);
        _offer = Offer({newOwner: newOwner, endsAt: Time.timestamp() + LIFETIME});
        emit OwnershipOffered(newOwner);
    }

    function acceptOwnership() external whenNotFrozen {
        Offer memory offer = _offer;
        if (msg.sender != offer.newOwner) revert NotAllowed(msg.sender);
        if (block.timestamp > offer.endsAt) revert TooLate(offer.endsAt);
        _changeOwner(msg.sender);
    }

    // ------------------------------------------------------------------ who may do what

    function owner() public view override returns (address) {
        return signer();
    }

    function _authorizeOwner() internal override {
        // The EntryPoint only passes on what `validateUserOp` has accepted.
        if (msg.sender != owner() && msg.sender != address(entryPoint())) revert NotAllowed(msg.sender);
        _settleFees();
    }

    function _authorizeSelf() internal view override {
        if (msg.sender != address(this)) revert NotAllowed(msg.sender);
    }

    function _changeOwner(address newOwner) internal override {
        _checkNewOwner(newOwner);
        emit OwnerChanged(owner(), newOwner);
        // Whatever the last owner has prepared ends here. They may have been a thief.
        delete _offer;
        ++_era;
        _setSigner(newOwner);
    }

    // ------------------------------------------------------------------ ERC-4337

    function _validateUserOp(PackedUserOperation calldata userOp, bytes32 userOpHash, bytes calldata signature)
        internal
        override
        whenNotFrozen
        returns (uint256)
    {
        return super._validateUserOp(userOp, userOpHash, signature);
    }

    function _payPrefund(uint256 missingAccountFunds) internal override {
        _takeFees(missingAccountFunds);
        super._payPrefund(missingAccountFunds);
    }

    // ------------------------------------------------------------------ tokens

    function _sendToken(IERC20 token, address to, uint256 amount) private {
        uint256 before = token.balanceOf(address(this));
        token.safeTransfer(to, amount);
        // Some tokens take a fee on top, or read certain amounts as "everything".
        if (token.balanceOf(address(this)) + amount < before) revert TookTooMuch(address(token));
    }
}
