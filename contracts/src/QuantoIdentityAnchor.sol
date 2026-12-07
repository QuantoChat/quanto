// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @title QuantoIdentityAnchor
/// @notice Optional immutable Ethereum-address-to-Quanto-identity anchor.
/// @dev This contract authenticates initial registration with Ethereum's existing
///      transaction signature scheme. It DOES NOT verify ML-DSA or make Ethereum
///      quantum-resistant. Messaging authentication remains entirely separate.
///      There is no owner, upgrade, fee, custody, deletion or key-recovery path.
contract QuantoIdentityAnchor {
    error EmptyIdentity();
    error AlreadyAnchored();
    mapping(address account => bytes32 identity) public identityOf;
    event IdentityAnchored(address indexed account, bytes32 indexed identity);

    /// @notice Permanently anchor the caller's Quanto identity fingerprint.
    /// @dev Registration is irreversible. Back up the identity before calling.
    ///      No third party can register for another address through this API.
    function anchor(bytes32 identity) external {
        if (identity == bytes32(0)) revert EmptyIdentity();
        if (identityOf[msg.sender] != bytes32(0)) revert AlreadyAnchored();
        identityOf[msg.sender] = identity;
        emit IdentityAnchored(msg.sender, identity);
    }
}
