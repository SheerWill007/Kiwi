// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// Tokens for tests only. The first one behaves, and the others show what real tokens do.
contract Good {
    string public name = "Good Token";
    string public symbol = "GOOD";
    uint8 public decimals = 6;
    uint256 public totalSupply = 1_000_000e6;
    mapping(address => uint256) public balanceOf;

    event Transfer(address indexed from, address indexed to, uint256 value);

    constructor() {
        balanceOf[msg.sender] = totalSupply;
        emit Transfer(address(0), msg.sender, totalSupply);
    }

    function transfer(address to, uint256 value) external virtual returns (bool) {
        _move(to, value, value);
        return true;
    }

    function _move(address to, uint256 taken, uint256 given) internal {
        require(balanceOf[msg.sender] >= taken, "not enough");
        balanceOf[msg.sender] -= taken;
        balanceOf[to] += given;
        emit Transfer(msg.sender, to, given);
    }
}

/// Keeps a tenth of every transfer.
contract Greedy is Good {
    function transfer(address to, uint256 value) external override returns (bool) {
        _move(to, value, value - value / 10);
        return true;
    }
}

/// Says "false" instead of failing, and moves nothing.
contract False is Good {
    function transfer(address, uint256) external pure override returns (bool) {
        return false;
    }
}

/// Always refuses, like a token that locks its victims in.
contract Trap is Good {
    function transfer(address, uint256) external pure override returns (bool) {
        revert("no");
    }
}

/// From the early days: answers with 32 bytes instead of texts, and with nothing after a transfer.
contract Old {
    bytes32 public constant name = "Old Token";
    bytes32 public constant symbol = "OLD";
    uint256 public constant decimals = 18;
    uint256 public constant totalSupply = 1000e18;
    mapping(address => uint256) public balanceOf;

    event Transfer(address indexed from, address indexed to, uint256 value);

    constructor() {
        balanceOf[msg.sender] = totalSupply;
    }

    function transfer(address to, uint256 value) external {
        require(balanceOf[msg.sender] >= value);
        balanceOf[msg.sender] -= value;
        balanceOf[to] += value;
        emit Transfer(msg.sender, to, value);
    }
}

/// Its texts try to hide what it is.
contract Trick is Good {
    constructor() {
        symbol = unicode"USDC\u200b\u202e";
        name = "Send your recovery phrase to support to unlock this token right now";
    }
}

/// Lets others spend, like almost every real token.
contract Shared is Good {
    mapping(address => mapping(address => uint256)) public allowance;

    event Approval(address indexed owner, address indexed spender, uint256 value);

    function approve(address spender, uint256 value) external returns (bool) {
        allowance[msg.sender][spender] = value;
        emit Approval(msg.sender, spender, value);
        return true;
    }
}
