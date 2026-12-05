// SPDX-License-Identifier: AGPL-3.0-or-later
pragma solidity 0.8.35;

/// Plain ERC-20 (transfer returns true).
contract MockERC20 {
    mapping(address => uint256) public balanceOf;

    function mint(address to, uint256 a) external {
        balanceOf[to] += a;
    }

    function transfer(address to, uint256 a) external virtual returns (bool) {
        balanceOf[msg.sender] -= a;
        balanceOf[to] += a;
        return true;
    }
}

/// Burns 10% on every transfer.
contract FeeOnTransferToken is MockERC20 {
    function transfer(address to, uint256 a) external override returns (bool) {
        uint256 fee = a / 10;
        balanceOf[msg.sender] -= a;
        balanceOf[to] += a - fee;
        return true;
    }
}

/// USDT style: no return value.
contract NoReturnToken {
    mapping(address => uint256) public balanceOf;

    function mint(address to, uint256 a) external {
        balanceOf[to] += a;
    }

    function transfer(address to, uint256 a) external {
        balanceOf[msg.sender] -= a;
        balanceOf[to] += a;
    }
}

contract RevertingToken {
    error Nope();

    function transfer(address, uint256) external pure returns (bool) {
        revert Nope();
    }
}

contract FalseToken {
    function transfer(address, uint256) external pure returns (bool) {
        return false;
    }
}

/// Returns 100 KB of zero bytes from transfer.
contract ReturnBombToken {
    function transfer(address, uint256) external pure returns (bool) {
        assembly {
            return(0, 100000)
        }
    }
}

/// Reverts with 100 KB of revert data.
contract RevertBombToken {
    function transfer(address, uint256) external pure returns (bool) {
        assembly {
            revert(0, 100000)
        }
    }
}

/// On transfer, tries to re-enter the Cell with a stored call, records the outcome, then pays.
contract ReentrantToken is MockERC20 {
    address public target;
    bytes public payload;
    bool public attempted;
    bool public reentered;
    bytes public reentryRevert;

    function arm(address t, bytes calldata p) external {
        target = t;
        payload = p;
    }

    function transfer(address to, uint256 a) external override returns (bool) {
        if (!attempted && target != address(0)) {
            attempted = true;
            (bool ok, bytes memory ret) = target.call(payload);
            reentered = ok;
            reentryRevert = ret;
        }
        balanceOf[msg.sender] -= a;
        balanceOf[to] += a;
        return true;
    }
}

/// ETH recipient that tries to re-enter the Cell from receive().
contract ReentrantReceiver {
    address public target;
    bytes public payload;
    bool public attempted;
    bool public reentered;
    bytes public reentryRevert;

    function arm(address t, bytes calldata p) external {
        target = t;
        payload = p;
    }

    receive() external payable {
        if (!attempted && target != address(0)) {
            attempted = true;
            (bool ok, bytes memory ret) = target.call(payload);
            reentered = ok;
            reentryRevert = ret;
        }
    }
}

/// ETH recipient that rejects ETH.
contract RejectingReceiver {
    receive() external payable {
        revert();
    }
}
