# 0027: What the user's other devices are connected with

Status: accepted

## Context

The brief wants a table for connected apps on the optional server. A connection belongs to one device, and only that
device can use it or end it. But somebody who sits at another one may want to know what is still connected, and to end it.
Which websites somebody uses is nobody else's business, so the server must not learn it.

## Decision

- **Part of the exchange between devices** ([0015](0015-names-on-several-devices.md)), and off until the user turns that on.
- **Every device has one list, and writes only its own.** It has the name of the device, such as "Chrome on Windows", its
  connections, and which connections of other devices the user wants to end. Two devices cannot get in each other's way.
- **Ending one is a wish.** It names exactly this connection, with the moment when it began. The other device carries it
  out as soon as the user has unlocked it, and tells its website or app as always. If the user has connected the same
  website again since, that is another connection, and it stays.
- **The wallet encrypts the lists,** with a key of their own from the recovery phrase. The name of the device and the
  version are part of the encryption, so the server can neither mix up two devices nor pass an old list off as a new one.
  If it holds a list back, the others see something that is out of date. No wish can do harm by coming late.
- **Lists have sizes in steps of 1 KiB,** so that the size says little. With more than 60 KiB, the oldest connections stay
  out.
- **Lists go away** when the device stops taking part, when nobody has heard from it for 90 days, or when there are more
  than 20. A device in use writes its list again every 30 days.
- **Never in a list:** a key, the address of an account, or the key of a connection.

## Format

Like the names, encrypted with AES-256-GCM. The key comes from HKDF-SHA256 with `kiwi-wallet/sync/connections/1`, and the
additional data is `["kiwi-connections",1,"<device>",<version>]`. The text is JSON with spaces at its end:

```json
{
  "format": 1,
  "name": "Chrome on Windows",
  "connections": [
    {
      "id": "site https://app.example 1798761600000",
      "kind": "site",
      "name": "",
      "origin": "https://app.example",
      "account": "account 0",
      "since": 1798761600000
    }
  ],
  "endings": [{ "device": "<device>", "connection": "app <topic>" }]
}
```

An account that only this device has is `null`. The other devices then say that it is one they do not have.

## Cost

- A connection ends only when somebody unlocks the other device. Until then it is of no use either: while the wallet is
  locked, a website sees no account.
- The server learns how many devices there are, and when something changes on one of them.
- The list of a wallet that was erased stays for up to 90 days, because there is nobody left who could delete it.
