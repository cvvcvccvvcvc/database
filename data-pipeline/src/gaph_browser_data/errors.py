"""User-facing data contract errors."""


class RunValidationError(ValueError):
    """Raised when a restored GAPH run violates the source-run contract."""


class ReleaseBuildError(ValueError):
    """Raised when a browser release cannot be built or verified safely."""
