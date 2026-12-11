import { dlopen } from "bun:ffi";
import { unlinkSync } from "node:fs";
import { basename } from "node:path";

/** The name of the copy of a library of the binary that Bun 1.3.12 writes to the temp folder, from `FileSystem.tmpname` in its `src/fs.zig`. */
const copyName = /^\.[0-9a-f]{16}-[0-9A-F]{8}\.dylib$/;

/**
 * Removes the copy of each library of the binary that this process loaded. Bun 1.3.12 opens a library of the binary from a copy that it
 * writes to the temp folder, and it never removes the copy. macOS keeps a loaded library after its file goes, so the copy goes as soon as
 * the library loads, and no end of the board leaves it. Only this process loaded the copy, so the copy of another process stays.
 */
export function removeLibraryCopies(): void {
  const { symbols } = dlopen("/usr/lib/libSystem.B.dylib", {
    _dyld_image_count: { returns: "u32" },
    _dyld_get_image_name: { args: ["u32"], returns: "cstring" },
  });
  for (let index = 0; index < symbols._dyld_image_count(); index++) {
    const path = String(symbols._dyld_get_image_name(index));
    if (copyName.test(basename(path))) unlinkSync(path);
  }
}
