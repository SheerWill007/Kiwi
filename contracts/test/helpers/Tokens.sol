// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {ERC1155} from "@openzeppelin/contracts/token/ERC1155/ERC1155.sol";

contract TestToken is ERC20("Test", "TEST") {
    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// Takes one percent more than it was told to.
contract FeeOnTopToken is TestToken {
    function transfer(address to, uint256 amount) public override returns (bool) {
        _burn(msg.sender, amount / 100);
        return super.transfer(to, amount);
    }
}

/// The recipient gets one percent less.
contract FeeInsideToken is TestToken {
    function transfer(address to, uint256 amount) public override returns (bool) {
        _burn(msg.sender, amount / 100);
        return super.transfer(to, amount - amount / 100);
    }
}

/// Moves a little less than it was told to, because it counts in shares (as stETH does).
contract RoundingToken is TestToken {
    function transfer(address to, uint256 amount) public override returns (bool) {
        return super.transfer(to, amount - 1);
    }
}

/// Tells the recipient about the money, as ERC-777 does.
contract TalkingToken is TestToken {
    function transfer(address to, uint256 amount) public override returns (bool) {
        super.transfer(to, amount);
        if (to.code.length > 0) IListener(to).onTokens();
        return true;
    }
}

interface IListener {
    function onTokens() external;
}

/// Does not follow ERC-20 closely: `transfer` returns nothing, or says that it failed.
contract OddToken {
    mapping(address => uint256) public balanceOf;
    bool private immutable FAILS;

    constructor(bool fails) {
        FAILS = fails;
    }

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function transfer(address to, uint256 amount) external {
        if (FAILS) {
            assembly ("memory-safe") {
                mstore(0, 0)
                return(0, 32)
            }
        }
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
    }
}

/// An NFT from the time before ERC-721, such as CryptoKitties. Its `transfer` looks like that of a token.
contract OldNft {
    mapping(uint256 item => address) public ownerOf;
    mapping(address => uint256) public balanceOf;

    function mint(address to, uint256 item) external {
        ownerOf[item] = to;
        ++balanceOf[to];
    }

    function transfer(address to, uint256 item) external {
        require(ownerOf[item] == msg.sender);
        ownerOf[item] = to;
        --balanceOf[msg.sender];
        ++balanceOf[to];
    }
}

contract TestNft is ERC721("Album", "ALBUM") {
    function mint(address to, uint256 item) external {
        _safeMint(to, item);
    }
}

contract TestItems is ERC1155("") {
    function mint(address to, uint256 item, uint256 amount) external {
        _mint(to, item, amount, "");
    }

    function mintBatch(address to, uint256[] calldata items, uint256[] calldata amounts) external {
        _mintBatch(to, items, amounts, "");
    }
}
