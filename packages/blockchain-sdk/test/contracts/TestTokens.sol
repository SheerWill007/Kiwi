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

    function transferFrom(address from, address to, uint256 value) external returns (bool) {
        allowance[from][msg.sender] -= value;
        balanceOf[from] -= value;
        balanceOf[to] += value;
        emit Transfer(from, to, value);
        return true;
    }
}

/// Lets others spend as well, but does not report it. Some old tokens are like this.
contract Quiet is Good {
    mapping(address => mapping(address => uint256)) public allowance;

    function approve(address spender, uint256 value) external returns (bool) {
        allowance[msg.sender][spender] = value;
        return true;
    }
}

/// Spends tokens for others, like Permit2. Whoever has allowed it to spend a token decides here who else may.
contract Keeper {
    mapping(address => mapping(address => mapping(address => uint160))) public allowance;

    event Approval(
        address indexed owner, address indexed token, address indexed spender, uint160 amount, uint48 expiration
    );

    function approve(address token, address spender, uint160 amount, uint48 expiration) external {
        allowance[msg.sender][token][spender] = amount;
        emit Approval(msg.sender, token, spender, amount, expiration);
    }

    function transferFrom(address from, address to, uint160 amount, address token) external {
        allowance[from][token][msg.sender] -= amount;
        Shared(token).transferFrom(from, to, amount);
    }
}

/// An app that trades with everybody who uses it.
contract App {
    receive() external payable {}

    /// Takes tokens and pays for them.
    function sell(Shared token, uint256 amount) external {
        token.transferFrom(msg.sender, address(this), amount);
        payable(msg.sender).transfer(amount * 1e9);
    }

    /// Sounds like a present, and takes everything that it may.
    function claim(Shared token) external {
        token.transferFrom(msg.sender, address(this), token.balanceOf(msg.sender));
    }
}

/// Unique items, like NFTs.
contract Items {
    mapping(uint256 => address) public ownerOf;

    event Transfer(address indexed from, address indexed to, uint256 indexed id);
    event Approval(address indexed owner, address indexed spender, uint256 indexed id);
    event ApprovalForAll(address indexed owner, address indexed spender, bool isApproved);

    function make(uint256 id) external {
        ownerOf[id] = msg.sender;
        emit Transfer(address(0), msg.sender, id);
    }

    function give(address to, uint256 id) external {
        require(ownerOf[id] == msg.sender);
        ownerOf[id] = to;
        emit Transfer(msg.sender, to, id);
    }

    function approve(address spender, uint256 id) external {
        emit Approval(msg.sender, spender, id);
    }

    function setApprovalForAll(address spender, bool isApproved) external {
        emit ApprovalForAll(msg.sender, spender, isApproved);
    }
}
