// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {IEntryPoint, PackedUserOperation} from "@openzeppelin/contracts/interfaces/IERC4337.sol";
import {Errors} from "@openzeppelin/contracts/utils/Errors.sol";

import {KiwiAccount} from "../src/KiwiAccount.sol";
import {KiwiAccountFactory} from "../src/KiwiAccountFactory.sol";
import {KiwiRecoveryModule} from "../src/KiwiRecoveryModule.sol";
import {WithAccount} from "./helpers/WithAccount.sol";

interface IGetSenderAddress {
    error SenderAddressResult(address sender);

    function getSenderAddress(bytes calldata initCode) external;
}

contract KiwiAccountFactoryTest is WithAccount {
    function test_TheFirstOperationCreatesTheAccount() public {
        KiwiAccount.Setup memory setup = _setup();
        address predicted = factory.addressOf(setup, "new");
        // The money can arrive before the account exists. It also pays for the creation.
        vm.deal(predicted, 1 ether);

        PackedUserOperation memory operation =
            _operation(predicted, abi.encodeCall(KiwiAccount.pay, (_payment(native, FRIEND, 0.5 ether))));
        operation.initCode = _initCode(setup, "new");
        vm.expectEmit(address(factory));
        emit KiwiAccountFactory.AccountCreated(predicted, OWNER);
        _handle(_sign(operation, OWNER_KEY));

        KiwiAccount created = KiwiAccount(payable(predicted));
        assertEq(FRIEND.balance, 0.5 ether);
        assertEq(created.owner(), OWNER);
        assertEq(created.FACTORY(), address(factory));
        (address[] memory guardians, uint256 threshold) = created.guardians();
        assertEq(guardians, setup.guardians);
        assertEq(threshold, 2);
        (uint256 perDay, uint256 left) = created.limitOf(native);
        assertEq(perDay, NATIVE_LIMIT);
        assertEq(left, 0.5 ether);
        (perDay, left) = created.limitOf(address(token));
        assertEq(perDay, TOKEN_LIMIT);
        assertEq(left, TOKEN_LIMIT);
        (perDay, left) = created.limitOf(fees);
        assertEq(perDay, FEE_LIMIT);
        assertLt(left, FEE_LIMIT);
        assertGt(BUNDLER.balance, 0);
    }

    function test_AnAccountIsTheSmallestPossibleProxy() public view {
        assertEq(
            address(account).code,
            abi.encodePacked(hex"363d3d373d3d3d363d73", factory.IMPLEMENTATION(), hex"5af43d82803e903d91602b57fd5bf3")
        );
    }

    function test_NobodyElseCanCreateAnAccount() public {
        address[3] memory others = [OWNER, STRANGER, address(ENTRY_POINT)];
        for (uint256 i = 0; i < others.length; ++i) {
            vm.expectRevert(abi.encodeWithSelector(KiwiAccountFactory.NotAllowed.selector, others[i]));
            vm.prank(others[i]);
            factory.createAccount(_setup(), "new");
        }
    }

    function test_AStrangerCannotCreateItWithAnOperationOfTheirOwn() public {
        KiwiAccount.Setup memory setup = _setup();
        address predicted = factory.addressOf(setup, "new");
        vm.deal(predicted, 1 ether);
        PackedUserOperation memory operation = _operation(predicted, "");
        operation.initCode = _initCode(setup, "new");
        operation = _sign(operation, 0xBAD);
        vm.expectRevert(abi.encodeWithSelector(IEntryPoint.FailedOp.selector, 0, "AA24 signature error"));
        _handle(operation);
        assertEq(predicted.code.length, 0);
    }

    function test_AnExistingAccountStaysAsItIs() public {
        _pay(native, FRIEND, 0.4 ether);
        address again = address(_create(_setup(), 0));
        assertEq(again, address(account));
        assertEq(_left(native), 0.6 ether);
    }

    function test_TheEntryPointFindsTheSameAddress() public {
        bytes memory initCode = _initCode(_setup(), "new");
        vm.expectRevert(
            abi.encodeWithSelector(IGetSenderAddress.SenderAddressResult.selector, factory.addressOf(_setup(), "new"))
        );
        IGetSenderAddress(address(ENTRY_POINT)).getSenderAddress(initCode);
    }

    /// If one of these did not count, somebody could create the account with their own guardians or limits.
    function testFuzz_EveryPartOfTheSetupChangesTheAddress(uint256 part, address other, uint104 amount, bytes32 salt)
        public
        view
    {
        KiwiAccount.Setup memory setup = _setup();
        address before = factory.addressOf(setup, 0);
        part = bound(part, 0, 8);
        if (part == 0) {
            vm.assume(other != OWNER);
            setup.owner = other;
        } else if (part == 1) {
            vm.assume(other != native);
            setup.limits[0].asset = other;
        } else if (part == 2) {
            vm.assume(amount != NATIVE_LIMIT);
            setup.limits[0].perDay = amount;
        } else if (part == 3) {
            setup.limits = new KiwiAccount.AssetLimit[](0);
        } else if (part == 4) {
            vm.assume(other != ANNA);
            setup.guardians[0] = other;
        } else if (part == 5) {
            (setup.guardians[0], setup.guardians[1]) = (setup.guardians[1], setup.guardians[0]);
        } else if (part == 6) {
            setup.guardians = _list(ANNA, BEN);
        } else if (part == 7) {
            setup.threshold = 3;
        } else {
            vm.assume(salt != 0);
            assertNotEq(factory.addressOf(setup, salt), before);
            return;
        }
        assertNotEq(factory.addressOf(setup, 0), before);
    }

    function test_RefusesAnImpossibleSetup() public {
        KiwiAccount.Setup memory setup = _setup();
        setup.owner = address(0);
        _expectRefusal(setup, abi.encodeWithSelector(KiwiRecoveryModule.BadOwner.selector, address(0)));

        setup = _setup();
        setup.guardians[1] = OWNER;
        _expectRefusal(setup, abi.encodeWithSelector(KiwiRecoveryModule.BadGuardian.selector, OWNER));

        setup = _setup();
        setup.threshold = 1;
        _expectRefusal(setup, abi.encodeWithSelector(KiwiRecoveryModule.BadThreshold.selector, 3, 1));
    }

    function test_AnAccountNeedsNoGuardiansAndNoLimits() public {
        KiwiAccount.Setup memory setup;
        setup.owner = OWNER;
        KiwiAccount bare = _create(setup, 0);
        (address[] memory guardians, uint256 threshold) = bare.guardians();
        assertEq(guardians.length, 0);
        assertEq(threshold, 0);
        (uint256 perDay, uint256 left) = bare.limitOf(native);
        assertEq(perDay, 0);
        assertEq(left, 0);
    }

    function test_NobodyCanSetUpAnAccountAgain() public {
        KiwiAccount.Setup memory setup = _setup();
        setup.owner = STRANGER;

        vm.prank(address(factory));
        vm.expectRevert(abi.encodeWithSelector(KiwiRecoveryModule.NotAllowed.selector, address(factory)));
        account.initialize(setup);

        address[3] memory others = [OWNER, STRANGER, address(ENTRY_POINT)];
        for (uint256 i = 0; i < others.length; ++i) {
            vm.expectRevert(abi.encodeWithSelector(KiwiRecoveryModule.NotAllowed.selector, others[i]));
            vm.prank(others[i]);
            account.initialize(setup);
        }

        // Nobody can set up the contract that holds the code, either.
        KiwiAccount implementation = factory.IMPLEMENTATION();
        assertEq(implementation.owner(), address(0));
        vm.expectRevert(abi.encodeWithSelector(KiwiRecoveryModule.NotAllowed.selector, STRANGER));
        vm.prank(STRANGER);
        implementation.initialize(setup);
    }

    /// With EIP-7702, the address of a person can point to this code. Nobody has set it up then.
    function test_NobodyCanTakeOverAnOrdinaryAddressThatPointsToTheCode() public {
        (address person, uint256 key) = makeAddrAndKey("person");
        vm.deal(person, 1 ether);
        vm.signAndAttachDelegation(address(factory.IMPLEMENTATION()), key);
        vm.prank(STRANGER);
        (bool success,) = person.call("");
        assertTrue(success);
        assertEq(person.code.length, 23);

        KiwiAccount.Setup memory setup = _setup();
        setup.owner = STRANGER;
        vm.prank(STRANGER);
        vm.expectRevert(abi.encodeWithSelector(KiwiRecoveryModule.NotAllowed.selector, STRANGER));
        KiwiAccount(payable(person)).initialize(setup);

        vm.prank(STRANGER);
        vm.expectRevert(abi.encodeWithSelector(KiwiRecoveryModule.NotAllowed.selector, STRANGER));
        KiwiAccount(payable(person)).pay(_payment(native, STRANGER, 1));
    }

    function test_SaysSoIfTheAccountCannotBeCreated() public {
        // An address that has already sent something cannot become a contract.
        vm.setNonce(factory.addressOf(_setup(), "new"), 1);
        address creator = factory.SENDER_CREATOR();
        vm.expectRevert(Errors.FailedDeployment.selector);
        vm.prank(creator);
        factory.createAccount(_setup(), "new");
    }

    function test_NeedsTheOfficialEntryPoint() public {
        vm.etch(address(ENTRY_POINT), "");
        vm.expectRevert();
        new KiwiAccountFactory();
    }

    function _expectRefusal(KiwiAccount.Setup memory setup, bytes memory reason) private {
        vm.prank(factory.SENDER_CREATOR());
        vm.expectRevert(reason);
        factory.createAccount(setup, 0);
    }

    function _initCode(KiwiAccount.Setup memory setup, bytes32 salt) private view returns (bytes memory) {
        return abi.encodePacked(factory, abi.encodeCall(KiwiAccountFactory.createAccount, (setup, salt)));
    }
}
