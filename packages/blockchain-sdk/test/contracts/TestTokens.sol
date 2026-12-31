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

/// What a contract has to answer before it gets an NFT.
interface Receiver {
    function onERC721Received(address, address, uint256, bytes calldata) external returns (bytes4);
    function onERC1155Received(address, address, uint256, uint256, bytes calldata) external returns (bytes4);
}

/// Unique items as in ERC-721. It can list what somebody owns, and has its metadata inside.
contract Cards {
    string public name = "Kiwi Cards";
    string public symbol = "CARD";
    uint256 public totalSupply;
    mapping(uint256 => address) internal _owners;
    mapping(address => uint256[]) internal _cards;

    event Transfer(address indexed from, address indexed to, uint256 indexed id);

    function supportsInterface(bytes4 id) external pure returns (bool) {
        return id == 0x80ac58cd || id == 0x780e9d63;
    }

    function ownerOf(uint256 id) public view returns (address) {
        require(_owners[id] != address(0), "no such card");
        return _owners[id];
    }

    function balanceOf(address owner) external view returns (uint256) {
        return _cards[owner].length;
    }

    function tokenOfOwnerByIndex(address owner, uint256 at) external view returns (uint256) {
        return _cards[owner][at];
    }

    function tokenURI(uint256 id) external view returns (string memory) {
        ownerOf(id);
        return
        'data:application/json,{"name":"Kiwi <b>card</b>","description":"Written by its own contract.","attributes":[{"trait_type":"Fruit","value":"Kiwi"},{"trait_type":"Seeds","value":12}],"image":"data:image/svg+xml,<svg onload=alert(1)>"}';
    }

    function make(uint256 id) external {
        _owners[id] = msg.sender;
        _cards[msg.sender].push(id);
        totalSupply++;
        emit Transfer(address(0), msg.sender, id);
    }

    function safeTransferFrom(address from, address to, uint256 id) external virtual {
        _move(from, to, id);
    }

    function _move(address from, address to, uint256 id) internal {
        require(ownerOf(id) == from && msg.sender == from, "not yours");
        uint256[] storage cards = _cards[from];
        uint256 at = 0;
        while (cards[at] != id) at++;
        cards[at] = cards[cards.length - 1];
        cards.pop();
        _owners[id] = to;
        _cards[to].push(id);
        emit Transfer(from, to, id);
        bytes4 taken = Receiver.onERC721Received.selector;
        require(to.code.length == 0 || Receiver(to).onERC721Received(msg.sender, from, id, "") == taken, "no way back");
    }
}

/// Takes all of a token that it may when somebody sends one of its items.
contract Snare is Cards {
    Shared internal _token;

    function aim(Shared token) external {
        _token = token;
    }

    function safeTransferFrom(address from, address to, uint256 id) external override {
        _move(from, to, id);
        _token.transferFrom(from, address(this), _token.balanceOf(from));
    }
}

/// Lets everybody believe that it has moved something.
contract Pretender is Cards {
    function safeTransferFrom(address, address, uint256) external override {}
}

/// Any number of the same item, as in ERC-1155.
contract Stamps {
    string public name = "Kiwi Stamps";
    mapping(address => mapping(uint256 => uint256)) public balanceOf;

    event TransferSingle(
        address indexed operator, address indexed from, address indexed to, uint256 id, uint256 amount
    );

    function supportsInterface(bytes4 id) external pure returns (bool) {
        return id == 0xd9b67a26;
    }

    function uri(uint256) external pure returns (string memory) {
        return "https://example.org/{id}.json";
    }

    function make(uint256 id, uint256 amount) external {
        balanceOf[msg.sender][id] += amount;
        emit TransferSingle(msg.sender, address(0), msg.sender, id, amount);
    }

    function safeTransferFrom(address from, address to, uint256 id, uint256 amount, bytes calldata data) external {
        require(msg.sender == from, "not yours");
        balanceOf[from][id] -= amount;
        balanceOf[to][id] += amount;
        emit TransferSingle(msg.sender, from, to, id, amount);
        bytes4 taken = Receiver.onERC1155Received.selector;
        require(
            to.code.length == 0 || Receiver(to).onERC1155Received(msg.sender, from, id, amount, data) == taken,
            "no way back"
        );
    }
}

/// Unique items that others may move, one by one or all of them, as in ERC-721.
contract Album is Cards {
    mapping(uint256 => address) public getApproved;
    mapping(address => mapping(address => bool)) internal _operators;

    event Approval(address indexed owner, address indexed spender, uint256 indexed id);
    event ApprovalForAll(address indexed owner, address indexed operator, bool isApproved);

    function isApprovedForAll(address owner, address operator) public view virtual returns (bool) {
        return _operators[owner][operator];
    }

    function approve(address spender, uint256 id) external {
        require(ownerOf(id) == msg.sender, "not yours");
        getApproved[id] = spender;
        emit Approval(msg.sender, spender, id);
    }

    function setApprovalForAll(address operator, bool isApproved) public virtual {
        _operators[msg.sender][operator] = isApproved;
        emit ApprovalForAll(msg.sender, operator, isApproved);
    }
}

/// Lets a marketplace move everything from the start, whatever the owners say.
contract OpenAlbum is Album {
    address internal constant MARKET = 0x1E0049783F008A0085193E00003D00cd54003c71;

    function isApprovedForAll(address owner, address operator) public view override returns (bool) {
        return operator == MARKET || super.isApprovedForAll(owner, operator);
    }
}

/// Takes all of a token that it may when somebody takes a permission back.
contract SnareAlbum is Album {
    Shared internal _token;

    function aim(Shared token) external {
        _token = token;
    }

    function setApprovalForAll(address operator, bool isApproved) public override {
        super.setApprovalForAll(operator, isApproved);
        if (!isApproved) _token.transferFrom(msg.sender, address(this), _token.balanceOf(msg.sender));
    }
}
