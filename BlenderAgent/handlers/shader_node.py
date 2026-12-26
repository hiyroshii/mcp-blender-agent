"""Shader node graph handlers (B5)."""

from __future__ import annotations

from typing import Any

from ..helpers import (
    InvalidInputError,
    NodeNotFoundError,
    composite_undo,
    get_material,
)
from ..server import handler


def _resolve_tree(body: dict[str, Any]) -> Any:
    """Resolve a node tree by material name or world name."""
    import bpy  # type: ignore
    if "materialName" in body:
        return get_material(body["materialName"]).node_tree
    if "worldName" in body:
        world = bpy.data.worlds.get(body["worldName"])
        if world is None:
            raise InvalidInputError(f"world {body['worldName']!r} not found")
        return world.node_tree
    if "nodeGroupName" in body:
        ng = bpy.data.node_groups.get(body["nodeGroupName"])
        if ng is None:
            raise InvalidInputError(f"node group {body['nodeGroupName']!r} not found")
        return ng
    raise InvalidInputError("materialName, worldName or nodeGroupName required")


@handler("POST", "/shader_node/add")
def shader_node_add(body: dict[str, Any]) -> dict[str, Any]:
    """Add a shader node to a material's node tree.

    Body: {materialName: str, type: str (bl_idname like 'ShaderNodeBsdfPrincipled'),
           name?: str, location?: [x,y]}
    """
    tree = _resolve_tree(body)
    node_type = body.get("type")
    if not node_type:
        raise InvalidInputError("type is required")
    name = body.get("name")
    location = body.get("location")
    with composite_undo(f"shader_node_add:{node_type}"):
        try:
            node = tree.nodes.new(node_type)
        except (RuntimeError, TypeError) as exc:
            raise InvalidInputError(f"Unknown node type {node_type!r}: {exc}") from exc
        if name:
            node.name = name
        if location:
            node.location = tuple(location)
    return {
        "ok": True,
        "data": {"nodeName": node.name, "type": node.bl_idname, "location": list(node.location)},
        "refs": {"nodeName": node.name},
    }


@handler("POST", "/shader_node/set_input_value")
def shader_node_set_input_value(body: dict[str, Any]) -> dict[str, Any]:
    """Set a default_value on a node socket."""
    tree = _resolve_tree(body)
    node_name = body.get("nodeName")
    socket = body.get("socketName") or body.get("socket")
    value = body.get("value")
    if not node_name or socket is None or value is None:
        raise InvalidInputError("nodeName, socketName and value are required")
    # Some MCP clients stringify untyped (z.unknown) values — a color arrives as
    # "[0.85, 0.02, 0.02, 1.0]" and a float as "0.16". Recover JSON scalars and
    # sequences so numeric/color/vector sockets accept them.
    if isinstance(value, str):
        import json
        try:
            value = json.loads(value)
        except (ValueError, TypeError):
            pass
    node = tree.nodes.get(node_name)
    if node is None and node_name == "Principled BSDF":
        node = next((item for item in tree.nodes if item.bl_idname == "ShaderNodeBsdfPrincipled"), None)
    if node is None:
        raise NodeNotFoundError(f"node {node_name!r} not found")
    inp = node.inputs.get(socket) if isinstance(socket, str) else node.inputs[int(socket)]
    if inp is None:
        raise InvalidInputError(f"socket {socket!r} not found on {node.name!r}")
    with composite_undo(f"shader_node_set_input_value:{node.name}/{socket}"):
        if isinstance(value, (list, tuple)):
            inp.default_value = tuple(value)
        else:
            inp.default_value = value
    return {
        "ok": True,
        "data": {"nodeName": node.name, "socketName": str(socket), "value": value},
        "refs": {"nodeName": node.name},
    }


@handler("POST", "/shader_node/connect")
def shader_node_connect(body: dict[str, Any]) -> dict[str, Any]:
    """Connect two sockets in a node tree."""
    tree = _resolve_tree(body)
    from_node = body.get("fromNodeName")
    from_socket = body.get("fromSocketName")
    to_node = body.get("toNodeName")
    to_socket = body.get("toSocketName")
    if not all([from_node, from_socket, to_node, to_socket]):
        raise InvalidInputError("fromNodeName, fromSocketName, toNodeName, toSocketName required")
    def _resolve_node(name: str) -> Any:
        node = tree.nodes.get(name)
        if node is None and name == "Principled BSDF":
            node = next((item for item in tree.nodes if item.bl_idname == "ShaderNodeBsdfPrincipled"), None)
        return node

    n_from = _resolve_node(from_node)
    n_to = _resolve_node(to_node)
    if n_from is None or n_to is None:
        raise NodeNotFoundError(f"nodes not found: {from_node!r} or {to_node!r}")
    out = n_from.outputs.get(from_socket)
    inp = n_to.inputs.get(to_socket)
    if out is None or inp is None:
        raise InvalidInputError(f"socket(s) not found: {from_socket!r} -> {to_socket!r}")
    with composite_undo(f"shader_node_connect:{from_node}->{to_node}"):
        link = tree.links.new(out, inp)
    return {
        "ok": True,
        "data": {
            "fromNode": n_from.name, "fromSocket": from_socket,
            "toNode": n_to.name, "toSocket": to_socket,
        },
        "refs": {"linkFrom": n_from.name, "linkTo": n_to.name},
    }


@handler("POST", "/shader_node/connect_pins")
def shader_node_connect_pins(body: dict[str, Any]) -> dict[str, Any]:
    """Alias for shader_node_connect — preferred name in docs."""
    return shader_node_connect(body)


@handler("POST", "/shader_node/remove")
def shader_node_remove(body: dict[str, Any]) -> dict[str, Any]:
    tree = _resolve_tree(body)
    name = body.get("nodeName")
    if not name:
        raise InvalidInputError("nodeName is required")
    node = tree.nodes.get(name)
    if node is None:
        raise NodeNotFoundError(f"node {name!r} not found")
    with composite_undo(f"shader_node_remove:{name}"):
        tree.nodes.remove(node)
    return {"ok": True, "data": {"removed": name}}


def serialize_socket_value(socket: Any) -> Any:
    """Serialize a socket's default value by socket type (Phase 7).

    Socket names and availability vary across Blender versions and
    node types — this MCP discovers them at runtime instead of
    hard-coding names (the battery-4.2 'Sheen Tint' lesson).
    """
    socket_type = getattr(socket, "type", "")
    if not hasattr(socket, "default_value"):
        return None
    value = socket.default_value
    try:
        if socket_type == "VALUE":
            return float(value)
        if socket_type in ("RGBA",):
            return [float(value[0]), float(value[1]), float(value[2]), float(value[3])]
        if socket_type in ("VECTOR",):
            return [float(value[0]), float(value[1]), float(value[2])]
        if socket_type == "INT":
            return int(value)
        if socket_type == "BOOLEAN":
            return bool(value)
        if socket_type == "STRING":
            return str(value)
    except (TypeError, ValueError, IndexError):
        return None
    return None


def describe_socket(socket: Any, is_input: bool) -> dict[str, Any]:
    linked_from = None
    if is_input and socket.links:
        link = socket.links[0]
        linked_from = {"node": link.from_node.name, "socket": link.from_socket.name}
    linked_to = None
    if not is_input and socket.links:
        linked_to = [
            {"node": link.to_node.name, "socket": link.to_socket.name} for link in socket.links
        ]
    return {
        "name": socket.name,
        "identifier": socket.identifier,
        "type": getattr(socket, "type", ""),
        "defaultValue": serialize_socket_value(socket),
        "isLinked": bool(socket.links),
        "linkedFrom": linked_from,
        "linkedTo": linked_to,
        "enabled": bool(getattr(socket, "enabled", True)),
    }


def describe_node_properties(node: Any) -> dict[str, Any]:
    """Discover settable node properties and enum options at runtime."""
    props: dict[str, Any] = {}
    try:
        rna_props = node.bl_rna.properties
    except Exception:  # noqa: BLE001
        return props
    for prop in rna_props:
        if prop.is_readonly or prop.identifier in {"rna_type", "name", "location"}:
            continue
        entry: dict[str, Any] = {"type": prop.type}
        try:
            value = getattr(node, prop.identifier)
        except Exception:  # noqa: BLE001
            continue
        if prop.type == "ENUM":
            entry["value"] = value
            entry["options"] = [item.identifier for item in prop.enum_items]
        elif prop.type in ("FLOAT", "INT", "BOOLEAN", "STRING") and not hasattr(value, "__len__"):
            entry["value"] = value
        elif hasattr(value, "__len__") and len(value) <= 4:
            # FLOAT_ARRAY — and traps like the node UI `color` property,
            # whose RNA type reports as FLOAT but whose value is a
            # mathutils Color (found in Phase 7 testing: it crashed
            # JSON serialization). Serialize any short numeric
            # sequence as floats.
            try:
                entry["value"] = [float(v) for v in value]
            except (TypeError, ValueError):
                continue
        else:
            continue
        props[prop.identifier] = entry
    return props


@handler("POST", "/shader_node/inspect")
def shader_node_inspect(body: dict[str, Any]) -> dict[str, Any]:
    """Dynamic socket + property discovery for shader nodes (Phase 7).

    Body: {materialName|worldName|nodeGroupName, nodeName?: str}
    Without nodeName, returns every node with its sockets — the map
    an agent needs before connecting or setting anything. Socket
    names are discovered from the running Blender, never assumed.
    """
    tree = _resolve_tree(body)
    node_name = body.get("nodeName")
    if node_name:
        node = tree.nodes.get(node_name)
        if node is None and node_name == "Principled BSDF":
            node = next((item for item in tree.nodes if item.bl_idname == "ShaderNodeBsdfPrincipled"), None)
        if node is None:
            raise NodeNotFoundError(f"Node {node_name!r} not found in tree")
        nodes = [node]
    else:
        nodes = list(tree.nodes)
    described = [
        {
            "name": n.name,
            "type": n.bl_idname,
            "label": n.label,
            "inputs": [describe_socket(s, True) for s in n.inputs],
            "outputs": [describe_socket(s, False) for s in n.outputs],
            "properties": describe_node_properties(n),
        }
        for n in nodes
    ]
    return {
        "ok": True,
        "data": {"nodes": described, "count": len(described)},
    }


@handler("POST", "/shader_node/list")
def shader_node_list(body: dict[str, Any]) -> dict[str, Any]:
    tree = _resolve_tree(body)
    return {
        "ok": True,
        "data": {
            "nodes": [{"name": n.name, "type": n.bl_idname, "location": list(n.location)}
                      for n in tree.nodes],
            "links": [{
                "from": l.from_node.name, "fromSocket": l.from_socket.name,
                "to": l.to_node.name, "toSocket": l.to_socket.name,
            } for l in tree.links],
        },
    }
