"""Reads settings from the environment. Unset or blank: the default. Invalid: the app won't start."""

import os
from collections.abc import Collection

from django.core.exceptions import ImproperlyConfigured


def _raw(name: str) -> str | None:
    value = os.environ.get(name)
    if value is None or not value.strip():
        return None
    return value.strip()


def env_str(name: str, default: str) -> str:
    return _raw(name) or default


def _env_number(name, default, minimum, maximum, convert, kind: str):
    raw = _raw(name)
    if raw is None:
        return default
    try:
        value = convert(raw)
    except ValueError:
        raise ImproperlyConfigured(f"{name} must be {kind}, got {raw!r}.") from None
    if not minimum <= value <= maximum:
        raise ImproperlyConfigured(f"{name} must be between {minimum} and {maximum}, got {value}.")
    return value


def env_int(name: str, default: int, *, minimum: int, maximum: int) -> int:
    return _env_number(name, default, minimum, maximum, int, "a whole number")


def env_float(name: str, default: float, *, minimum: float, maximum: float) -> float:
    return _env_number(name, default, minimum, maximum, float, "a number")


def env_choice(name: str, default: str, choices: Collection[str]) -> str:
    value = env_str(name, default)
    if value not in choices:
        raise ImproperlyConfigured(f"{name} must be one of {', '.join(sorted(choices))}, got {value!r}.")
    return value
