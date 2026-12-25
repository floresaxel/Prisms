/**
 * The part of expo-file-system's synchronous API this app uses. The package ships
 * it as TypeScript sources that don't pass this repo's stricter checks, so
 * tsconfig `paths` points type-checking here (Metro still loads the real one).
 */
export class Directory {
  constructor(...parts: (string | File | Directory)[]);
  readonly uri: string;
  exists: boolean;
  create(options?: { intermediates?: boolean; overwrite?: boolean }): void;
  delete(): void;
}

export class File {
  constructor(...parts: (string | File | Directory)[]);
  readonly uri: string;
  readonly name: string;
  exists: boolean;
  text(): string;
  write(content: string | Uint8Array): void;
  create(options?: { intermediates?: boolean; overwrite?: boolean }): void;
  delete(): void;
  move(to: File | Directory): void;
}

export class Paths {
  static readonly document: Directory;
  static readonly cache: Directory;
}