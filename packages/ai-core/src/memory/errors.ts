export class MemoryValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MemoryValidationError';
  }
}

export class MemoryNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MemoryNotFoundError';
  }
}

export class MemoryStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MemoryStateError';
  }
}

export class Mem0ProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'Mem0ProtocolError';
  }
}
