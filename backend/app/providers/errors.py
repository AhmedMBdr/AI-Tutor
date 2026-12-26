class ProviderError(RuntimeError):
    """Base error for swappable provider adapters."""


class ProviderUnavailableError(ProviderError):
    """Raised when a provider is misconfigured, unreachable, or returns an error."""


class ProviderCancelledError(ProviderError):
    """Raised when an in-flight provider call is cancelled."""


class VisionUnavailableError(ProviderError):
    """Raised when vision inference is disabled, unsupported, or unavailable."""


class ModelNotInstalledError(ProviderError, FileNotFoundError):
    """Raised when a required local model asset is not installed on disk."""
