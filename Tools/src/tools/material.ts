/**
 * Material / shader / node-group tools (B5).
 */

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { passthroughPost, registerTools } from "../tool-helpers.js";

export function registerMaterialTools(server: McpServer): void {
  registerTools(server, [
    {
      name: "material_create",
      description: "Create a Material (use_nodes=true by default). Idempotent on name.",
      inputSchema: {
        name: z.string().describe("Material name."),
        useNodes: z.boolean().optional().describe("Initialize node tree (default true)."),
      },
      handler: passthroughPost("/material/create"),
    },
    {
      name: "material_set_principled",
      description:
        "Set common Principled BSDF inputs in one call (base color, roughness, metallic, emission, alpha, IOR, specular). Only provided keys are applied; socket names resolved version-tolerantly. Use after material_create instead of multiple shader_node_set_input_value calls.",
      inputSchema: {
        materialName: z.string().describe("Material (must have a Principled BSDF)."),
        baseColor: z.array(z.number()).optional().describe("[r,g,b,a] linear, 0..1."),
        roughness: z.number().min(0).max(1).optional().describe("0=mirror, 1=matte."),
        metallic: z.number().min(0).max(1).optional().describe("0=dielectric, 1=metal."),
        emissionColor: z.array(z.number()).optional().describe("[r,g,b,a] emission color."),
        emissionStrength: z.number().min(0).optional().describe("Emission strength."),
        alpha: z.number().min(0).max(1).optional().describe("Opacity."),
        ior: z.number().min(0).optional().describe("Index of refraction."),
        specular: z.number().min(0).max(1).optional().describe("Specular IOR level."),
      },
      handler: passthroughPost("/material/set_principled"),
    },
    {
      name: "material_delete",
      description: "Delete a material datablock.",
      inputSchema: { materialName: z.string().describe("Material to delete.") },
      handler: passthroughPost("/material/delete"),
    },
    {
      name: "material_assign_slot",
      description: "Assign a material to an object's slot (creates the slot if missing).",
      inputSchema: {
        objectName: z.string().describe("Target object."),
        materialName: z.string().describe("Material to assign."),
        slotIndex: z.number().int().nonnegative().optional().describe("Slot index (default 0)."),
      },
      handler: passthroughPost("/material/assign_slot"),
    },
    {
      name: "material_slot_add",
      description: "Append an empty material slot on a mesh object.",
      inputSchema: { objectName: z.string().describe("Mesh object.") },
      handler: passthroughPost("/material/slot_add"),
    },
    {
      name: "material_create_procedural_grid",
      description:
        "Create a checker/grid procedural material (good for blockout visualization).",
      inputSchema: {
        name: z.string().optional().describe("Material name (default 'Grid_BlockOut')."),
        squareSize: z.number().positive().optional().describe("Square size (default 0.5)."),
      },
      handler: passthroughPost("/material/create_procedural_grid"),
    },
    {
      name: "material_create_pbr_from_textures",
      description:
        "Create a Principled BSDF material wired to up to 4 PBR texture maps (baseColor, normal, metallic, roughness). Loads each image with correct color space (sRGB for baseColor, Non-Color for others), handles OpenGL or DirectX normal maps (auto-inverts green channel for DirectX), and wires the whole graph in one undo step. Returns the list of created texture nodes.",
      inputSchema: {
        name: z.string().describe("Material name (created or reused)."),
        baseColor: z
          .string()
          .optional()
          .describe("Absolute filepath to base color (albedo) texture (sRGB)."),
        normal: z
          .string()
          .optional()
          .describe("Absolute filepath to normal map (plugged via Normal Map node)."),
        metallic: z.string().optional().describe("Absolute filepath to metallic mask."),
        roughness: z.string().optional().describe("Absolute filepath to roughness map."),
        normalSpace: z
          .enum(["OpenGL", "DirectX"])
          .optional()
          .describe("Normal map convention (default 'OpenGL'). 'DirectX' auto-inverts the green channel."),
        uvMap: z
          .string()
          .optional()
          .describe("Specific UV map name to bind via UV Map node (default: active UV)."),
        replaceExisting: z
          .boolean()
          .optional()
          .describe("If true (default), wipe any existing node tree on this material."),
      },
      handler: passthroughPost("/material/create_pbr_from_textures"),
    },
  ]);
}

export function registerShaderNodeTools(server: McpServer): void {
  registerTools(server, [
    {
      name: "shader_node_add",
      description:
        "Add a node to a material/world/node-group tree by bl_idname (e.g. ShaderNodeBsdfPrincipled).",
      inputSchema: {
        materialName: z.string().optional().describe("Material owning the tree."),
        worldName: z.string().optional().describe("World owning the tree."),
        nodeGroupName: z.string().optional().describe("Node group tree name."),
        type: z.string().describe("Node bl_idname."),
        name: z.string().optional().describe("Node name."),
        location: z.tuple([z.number(), z.number()]).optional().describe("Editor [x,y] location."),
      },
      handler: passthroughPost("/shader_node/add"),
    },
    {
      name: "shader_node_set_input_value",
      description: "Set the default_value on a shader node input socket.",
      inputSchema: {
        materialName: z.string().optional().describe("Material tree."),
        worldName: z.string().optional().describe("World tree."),
        nodeGroupName: z.string().optional().describe("Node group tree."),
        nodeName: z.string().describe("Target node name."),
        socketName: z.union([z.string(), z.number().int()]).describe("Socket name or index."),
        value: z
          .union([z.number(), z.boolean(), z.string(), z.array(z.number())])
          .describe("New value (scalar, color [r,g,b,a], or vector)."),
      },
      handler: passthroughPost("/shader_node/set_input_value"),
    },
    {
      name: "shader_node_connect_pins",
      description: "Create a link between two shader node sockets.",
      inputSchema: {
        materialName: z.string().optional().describe("Material tree."),
        worldName: z.string().optional().describe("World tree."),
        nodeGroupName: z.string().optional().describe("Node group tree."),
        fromNodeName: z.string().describe("Source node name."),
        fromSocketName: z.string().describe("Source output socket."),
        toNodeName: z.string().describe("Target node name."),
        toSocketName: z.string().describe("Target input socket."),
      },
      handler: passthroughPost("/shader_node/connect_pins"),
    },
    {
      name: "shader_node_remove",
      description: "Delete a shader node from a tree.",
      inputSchema: {
        materialName: z.string().optional(),
        worldName: z.string().optional(),
        nodeGroupName: z.string().optional(),
        nodeName: z.string().describe("Node to remove."),
      },
      handler: passthroughPost("/shader_node/remove"),
    },
    {
      name: "shader_node_list",
      description: "Snapshot of all nodes and links in a shader tree.",
      inputSchema: {
        materialName: z.string().optional(),
        worldName: z.string().optional(),
        nodeGroupName: z.string().optional(),
      },
      handler: passthroughPost("/shader_node/list"),
    },
    {
      name: "shader_node_inspect",
      description:
        "Dynamic socket and property discovery for shader nodes (Phase 7): every input/output with name, type, default value, link state, plus settable node properties and their enum options — all read from the running Blender. Use BEFORE connecting or setting values: socket names vary across versions (e.g. 'Sheen Tint'). Omit nodeName to inspect the whole tree.",
      inputSchema: {
        materialName: z.string().optional(),
        worldName: z.string().optional(),
        nodeGroupName: z.string().optional(),
        nodeName: z.string().optional().describe("One node. Omit for the whole tree."),
      },
      handler: passthroughPost("/shader_node/inspect"),
    },
    {
      name: "material_inspect",
      description:
        "Inspect a material (Phase 7): user count (shared-material warning), shading settings, node list and the Principled inputs with current values, discovered at runtime.",
      inputSchema: {
        materialName: z.string().describe("Material name."),
      },
      handler: passthroughPost("/material/inspect"),
    },
    {
      name: "material_set_principled_inputs",
      description:
        "Set any Principled BSDF inputs by exact socket name in one call (Phase 7) — Transmission Weight, Coat Weight, Sheen Tint, anything the node actually has. All names and value shapes are validated against the live node BEFORE applying: an unknown socket rejects the whole call with the available list, so a batch never half-applies. Use material_inspect or shader_node_inspect to discover names.",
      inputSchema: {
        materialName: z.string().describe("Material name."),
        inputs: z
          .record(z.string(), z.union([z.number(), z.array(z.number())]))
          .describe("Map of socket name to a number (VALUE sockets) or number array (RGBA/VECTOR sockets)."),
      },
      handler: passthroughPost("/material/set_principled_inputs"),
    },
  ]);
}

export function registerNodeGroupTools(server: McpServer): void {
  registerTools(server, [
    {
      name: "node_group_create",
      description: "Create a new node-group datablock (default ShaderNodeTree).",
      inputSchema: {
        name: z.string().describe("Node group name."),
        treeType: z
          .enum(["ShaderNodeTree", "GeometryNodeTree", "CompositorNodeTree"])
          .optional()
          .describe("Tree type (default ShaderNodeTree)."),
      },
      handler: passthroughPost("/node_group/create"),
    },
    {
      name: "node_group_instance_in_material",
      description: "Add a ShaderNodeGroup pointing at an existing node group, in a material.",
      inputSchema: {
        materialName: z.string().describe("Host material."),
        nodeGroupName: z.string().describe("Existing node group to instance."),
        location: z.tuple([z.number(), z.number()]).optional().describe("Editor location."),
      },
      handler: passthroughPost("/node_group/instance_in_material"),
    },
  ]);
}
