// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
import {QuantoIdentityAnchor} from "../src/QuantoIdentityAnchor.sol";
interface Vm { function prank(address) external; function expectRevert(bytes4) external; function deal(address,uint256) external; }
contract QuantoIdentityAnchorTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    QuantoIdentityAnchor registry;
    function setUp() public { registry = new QuantoIdentityAnchor(); }
    function testAnchorOwnIdentity() public { registry.anchor(bytes32(uint256(123))); require(registry.identityOf(address(this)) == bytes32(uint256(123))); }
    function testCannotOverwrite() public { registry.anchor(bytes32(uint256(123))); vm.expectRevert(QuantoIdentityAnchor.AlreadyAnchored.selector); registry.anchor(bytes32(uint256(456))); }
    function testCannotReanchorSameIdentity() public { registry.anchor(bytes32(uint256(123))); vm.expectRevert(QuantoIdentityAnchor.AlreadyAnchored.selector); registry.anchor(bytes32(uint256(123))); }
    function testRejectEmpty() public { vm.expectRevert(QuantoIdentityAnchor.EmptyIdentity.selector); registry.anchor(bytes32(0)); }
    function testOtherAddressCannotSetVictimIdentity() public { vm.prank(address(0xB0B)); registry.anchor(bytes32(uint256(123))); require(registry.identityOf(address(0xA11CE)) == bytes32(0)); }
    function testRejectValue() public { vm.deal(address(this),1 ether); (bool ok,) = address(registry).call{value:1}(abi.encodeCall(registry.anchor,(bytes32(uint256(1))))); require(!ok); require(address(registry).balance==0); }
    function testNoFallback() public { (bool ok,) = address(registry).call(""); require(!ok); }
    function testFuzzIndependentAnchors(address account,bytes32 identity) public {
        if(account == address(0) || identity == bytes32(0)) return;
        vm.prank(account); registry.anchor(identity);
        require(registry.identityOf(account)==identity);
    }
}
