"""User-facing data contract errors."""


class RunValidationError(ValueError):
    """Raised when a restored GAPH run violates the source-run contract."""
