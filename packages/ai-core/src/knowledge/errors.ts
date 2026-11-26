export class KnowledgeValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'KnowledgeValidationError';
  }
}

export class WeKnoraProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WeKnoraProtocolError';
  }
}
