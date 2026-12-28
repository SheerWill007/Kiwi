//! Whose signature it is. There is nothing secret here: a signature and the text belong to whoever sent them.

use alloy_primitives::{Address, eip191_hash_message, hex};
use k256::ecdsa::{RecoveryId, Signature, VerifyingKey};

/// The account that has signed this text with `personal_sign`, or nothing if this cannot be a signature.
pub fn signer_of(text: &str, signature: &str) -> Option<Address> {
    let bytes: [u8; 65] = hex::decode_to_array(signature).ok()?;
    let (pair, last) = bytes.split_first_chunk::<64>()?;
    let recovery = match last {
        [last @ (27 | 28)] => RecoveryId::from_byte(last - 27)?,
        _ => return None,
    };
    let signature = Signature::from_slice(pair).ok()?;
    let hash = eip191_hash_message(text);
    let key = VerifyingKey::recover_from_prehash(hash.as_slice(), &signature, recovery).ok()?;
    address_of(&key)
}

pub fn address_of(key: &VerifyingKey) -> Option<Address> {
    let point = key.to_sec1_point(false);
    // The first byte only says how the rest is written.
    let (_, point) = point.as_bytes().split_first()?;
    (point.len() == 64).then(|| Address::from_raw_public_key(point))
}

#[cfg(test)]
mod tests {
    use alloy_primitives::address;

    use super::*;

    /// Made by Foundry. The wallet has a test with the same signature.
    const HELLO: &str = "0xd872aea9095a35f1d2c90d6c361a6c828783b23a5fef8613b573df4cc5b313ff4ef280610feee1d22895e07c5337c4c84f85f0ffe47d091c5d10c657bab6f1fc1b";
    const SIGNER: Address = address!("9d8A62f656a8d1615C1294fd71e9CFb3E4855A4F");

    #[test]
    fn finds_the_signer() {
        assert_eq!(signer_of("Hello", HELLO), Some(SIGNER));
        // Another text gives another account, and never an error that says more.
        assert_ne!(signer_of("Hello!", HELLO), Some(SIGNER));
    }

    #[test]
    fn refuses_what_is_no_signature() {
        let (pair, last) = HELLO.split_at(130);
        assert_eq!(last, "1b");
        for wrong in [
            String::new(),
            "0x".to_owned(),
            pair.to_owned(),
            format!("{HELLO}00"),
            format!("{pair}00"),
            format!("{pair}1d"),
            format!("0x{}1b", "00".repeat(64)),
            format!("0x{}1b", "ff".repeat(64)),
            HELLO.replace('a', "g"),
        ] {
            assert_eq!(signer_of("Hello", &wrong), None, "{wrong}");
        }
    }
}
