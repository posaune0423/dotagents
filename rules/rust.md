---
paths:
  - "**/*.rs"
---

# Rust

## Organization and Types

- Organize modules by feature rather than splitting types and implementations into separate files (`types.rs` / `impls.rs`), so related structs, enums, and `impl` blocks stay together.
- Keep structs small and composable to improve borrow-checker ergonomics and API flexibility.
- Wrap primitive IDs or distinct domain values in newtype structs (`struct UserId(u64)`) so the compiler catches swapped arguments.
- Use the Builder pattern only for structs with many optional fields or complex initialization; stick to plain constructors for simple structs.
- Put generic bounds on `impl` blocks or functions rather than on `struct`/`enum` definitions unless the bound is intrinsic to the type layout, so callers do not inherit unnecessary trait requirements.

## Performance

- Default to `Vec` for sequences and `HashMap` for maps; switch to `VecDeque`, `BTreeMap`, or `LinkedList` only when profiling or ordering requirements justify it.
- Pre-allocate with `with_capacity` when the approximate collection size is known beforehand to avoid repeated reallocations.

## Error Handling and Safety

- Return `Result<T, E>` for recoverable errors and reserve `panic!` for unrecoverable bugs or invariant violations.
- Precede every `unsafe` block with a `// SAFETY:` comment explaining why the invariants hold so reviewers can verify soundness locally.

## Testing

- Place isolated unit tests in a `#[cfg(test)] mod tests` block inside the module under test.
- Include `rustdoc` examples on public APIs so documentation stays compiled and verified as tests.
