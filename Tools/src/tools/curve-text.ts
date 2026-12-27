/**
 * Curve and text tools (Phase 5).
 */

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import { passthroughPost, registerTools } from "../tool-helpers.js";

const Vec3 = z.tuple([z.number(), z.number(), z.number()]);

export function registerCurveTextTools(server: McpServer): void {
  registerTools(server, [
    {
      name: "curve_create",
      description:
        "Create a curve object through the given points (POLY or BEZIER spline), with optional bevel depth for a tube-like profile and optional closed loop.",
      inputSchema: {
        name: z.string().describe("Object name."),
        points: z.array(Vec3).min(2).describe("Spline points [[x,y,z], ...]."),
        splineType: z.enum(["POLY", "BEZIER"]).optional().describe("Default POLY."),
        bevelDepth: z.number().min(0).optional().describe("Tube radius. Default 0 (line)."),
        bevelResolution: z.number().int().min(0).max(32).optional().describe("Bevel profile resolution."),
        closed: z.boolean().optional().describe("Close the loop."),
        location: Vec3.optional().describe("Object location."),
      },
      handler: passthroughPost("/curve/create"),
    },
    {
      name: "text_create",
      description:
        "Create a text (FONT) object with the given body text. Convert it with object_convert_to_mesh when a mesh is needed.",
      inputSchema: {
        name: z.string().optional().describe("Object name. Default 'Text'."),
        text: z.string().min(1).describe("Text body."),
        size: z.number().positive().optional().describe("Font size. Default 1."),
        alignX: z.enum(["LEFT", "CENTER", "RIGHT", "JUSTIFY"]).optional().describe("Horizontal alignment."),
        extrude: z.number().min(0).optional().describe("Extrusion depth. Default 0."),
        location: Vec3.optional().describe("Object location."),
      },
      handler: passthroughPost("/text/create"),
    },
    {
      name: "object_convert_to_mesh",
      description:
        "Convert a CURVE or FONT object into a mesh (evaluated depsgraph conversion; works headless). Replaces the source object, keeping its name, transform and materials.",
      inputSchema: {
        objectName: z.string().describe("Curve or font object to convert."),
      },
      handler: passthroughPost("/object/convert_to_mesh"),
    },
  ]);
}
