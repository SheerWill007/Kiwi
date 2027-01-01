// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {
    AccessControlDefaultAdminRules
} from "@openzeppelin/contracts/access/extensions/AccessControlDefaultAdminRules.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";
import {Time} from "@openzeppelin/contracts/utils/types/Time.sol";

/// @title A list of tokens that somebody has checked
/// @notice Curators add tokens of this network, and remove them. "Verified" means that a curator has looked at the
/// address. It does not mean that a token is worth anything, or that it is safe. Nobody has audited this contract.
///
/// A new token only counts after a day. If somebody steals the key of a curator, there is time to remove what they have
/// added before a wallet believes it. Removing works at once.
contract KiwiTokenRegistry is AccessControlDefaultAdminRules {
    using EnumerableSet for EnumerableSet.AddressSet;
    using SafeERC20 for IERC20;

    bytes32 public constant CURATOR_ROLE = keccak256("CURATOR_ROLE");

    /// @notice How long a new token waits until it counts.
    uint48 public constant DELAY = 1 days;

    /// @notice How long it takes to hand over the administration.
    uint48 public constant ADMIN_DELAY = 3 days;

    EnumerableSet.AddressSet private _tokens;
    mapping(address token => uint256) private _verifiedFrom;

    event TokenAdded(address indexed token, address indexed curator, uint256 verifiedFrom);
    event TokenRemoved(address indexed token, address indexed curator);

    error NotAToken(address token);
    error AlreadyListed(address token);
    error NotListed(address token);

    /// @param admin decides who is a curator. The best admin is a multisig.
    constructor(address admin, address[] memory curators) AccessControlDefaultAdminRules(ADMIN_DELAY, admin) {
        for (uint256 i = 0; i < curators.length; ++i) {
            _grantRole(CURATOR_ROLE, curators[i]);
        }
    }

    function add(address token) external onlyRole(CURATOR_ROLE) {
        // A mistyped address, or an account of a person, has no decimals. How many there are does not matter.
        // slither-disable-next-line unused-return
        (bool isToken,) = IERC20(token).tryGetDecimals();
        if (!isToken) revert NotAToken(token);
        if (!_tokens.add(token)) revert AlreadyListed(token);
        uint256 from = Time.timestamp() + DELAY;
        _verifiedFrom[token] = from;
        emit TokenAdded(token, msg.sender, from);
    }

    function remove(address token) external onlyRole(CURATOR_ROLE) {
        if (!_tokens.remove(token)) revert NotListed(token);
        delete _verifiedFrom[token];
        emit TokenRemoved(token, msg.sender);
    }

    function isVerified(address token) public view returns (bool) {
        uint256 from = _verifiedFrom[token];
        return from != 0 && block.timestamp >= from;
    }

    /// @return from when on the token counts, or zero if it is not on the list
    function verifiedFrom(address token) external view returns (uint256 from) {
        return _verifiedFrom[token];
    }

    function count() external view returns (uint256) {
        return _tokens.length();
    }

    /// @notice A part of the list, because all of it may be too much for one call. The order can change.
    /// @return tokens from `start` on, and before `end`
    /// @return isNow whether each of them counts already
    function list(uint256 start, uint256 end) external view returns (address[] memory tokens, bool[] memory isNow) {
        tokens = _tokens.values(start, end);
        isNow = new bool[](tokens.length);
        for (uint256 i = 0; i < tokens.length; ++i) {
            isNow[i] = isVerified(tokens[i]);
        }
    }
}
