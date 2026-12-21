import { dlopen } from "bun:ffi";
import { rmSync } from "node:fs";
import { basename } from "node:path";

/** The name of the copy of a library of the binary that Bun writes to the temp folder: `.bun-{uid}-{hash of the library}.dylib`, from `resolve_embedded_file_to_buf` in its `src/runtime/jsc_hooks.rs`. */
const copyName = /^\.bun-\d+-[0-9a-f]+\.dylib$/;

/**
 * Removes the copy of each library of the binary that this process loaded. Bun opens a library of the binary from a copy that it writes
 * to the temp folder, and it keeps the copy for the next run. macOS keeps a loaded library after its file goes, so the copy goes as soon as
 * the library loads, and no end of the board leaves it. A board that starts later writes the copy again. Each board loads the same copy, so
 * a board that started at the same time can have removed it already.
 */
export function removeLibraryCopies(): void {
  const { symbols } = dlopen("/usr/lib/libSystem.B.dylib", {
    _dyld_image_count: { returns: "u32" },
    _dyld_get_image_name: { args: ["u32"], returns: "cstring" },
  });
  for (let index = 0; index < symbols._dyld_image_count(); index++) {
    const path = String(symbols._dyld_get_image_name(index));
    if (copyName.test(basename(path))) rmSync(path, { force: true });
  }
}
