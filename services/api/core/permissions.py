from rest_framework.permissions import BasePermission


def has_workspace_permission(user, permission: str) -> bool:
    """One named permission in the caller's active workspace (from the auth service). The only place it is read."""
    permissions = getattr(user, "permissions", None)
    return permissions is not None and permissions.get(permission) is True


class IsWorkspaceMember(BasePermission):
    """Default for API endpoints: a verified caller in an active workspace they still belong to.
    Data must be scoped to request.user.workspace_id, never to a workspace the client names."""

    def has_permission(self, request, view):
        user = request.user
        return (
            getattr(user, "is_authenticated", False) is True
            and getattr(user, "workspace_id", None) is not None
            and getattr(user, "permissions", None) is not None
        )


class HasWorkspacePermission(IsWorkspaceMember):
    """A named permission, e.g. HasWorkspacePermission.of("editDossiers"). With any_of(...), one is enough."""

    permissions: tuple[str, ...] = ()

    @classmethod
    def of(cls, permission: str):
        return cls.any_of(permission)

    @classmethod
    def any_of(cls, *permissions: str):
        return type(f"HasWorkspacePermission_{'_or_'.join(permissions)}", (cls,), {"permissions": permissions})

    def has_permission(self, request, view):
        return super().has_permission(request, view) and any(
            has_workspace_permission(request.user, permission) for permission in self.permissions
        )
