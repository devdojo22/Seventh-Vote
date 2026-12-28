import uuid


def is_uuid(value) -> bool:
    """Whether `value` is a string holding a UUID."""
    if not isinstance(value, str):
        return False
    try:
        uuid.UUID(value)
    except ValueError:
        return False
    return True
