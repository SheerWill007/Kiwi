# 0023: Pictures of NFTs are painted again

Status: accepted

## Context

The picture of an NFT is a file at an address that its creator has chosen. Whoever loads it tells the creator that
somebody with this IP address looks at this item. The file can be an SVG with a script inside, a web page, or something
made to break the program that opens it.

## Decision

- **Nothing is ever loaded from the creator.** The server takes only the copies that Alchemy keeps, from the two places
  that are written down in the code, and follows no redirect.
- **The server paints them again.** It reads PNG and JPEG and nothing else, up to 4096 pixels on a side and with a limit
  for memory, and makes a new JPEG with at most 256 or 640 pixels on a side. Whatever else was in the file is gone. The
  program that reads the files is written in Rust.
- **The wallet takes only a JPEG,** with the right beginning and the right end, at most 640 pixels on a side and 500 KB.
  Kiwi's pages paint it on a canvas, pixel by pixel. No address of a picture ever appears in a page, so the content
  security policy still allows none from anywhere else.
- **Without such a copy, there is a pattern** made from the address and the number of the item. The page of the item
  says that it is only a pattern.
- **Collections that wait outside have no pictures at all,** see [0024](0024-unknown-collections-wait-outside.md).
- Pictures stay in memory, and are forgotten when the wallet locks. They never reach the disk.

## Cost

- No animations, videos, sounds or 3D models.
- An SVG shows up only if Alchemy has made a PNG of it.
- An NFT that was added by hand has a pattern, because nobody has a copy of its picture for Kiwi.
- Whoever runs the server can replace a picture. They cannot do more with it than that.
