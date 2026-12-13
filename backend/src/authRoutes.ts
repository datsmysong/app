import { FastifyInstance } from "fastify";
import { authRouteOptions } from "./lib/security";
import AuthCallbackGET from "./route/AuthCallbackGET";
import AuthRedirectionGET from "./route/AuthRedirectionGET";
import AuthRegister from "./route/AuthRegisterPOST";

// All routes prefixed with /auth
export default function authRoutes(
  server: FastifyInstance,
  opts: unknown,
  done: () => void
) {
  server.get("/callback", authRouteOptions, AuthCallbackGET);
  server.get("/redirection", authRouteOptions, AuthRedirectionGET);
  server.post(
    "/register",
    {
      ...authRouteOptions,
      schema: {
        body: {
          type: "object",
          // Display name is optional
          required: ["email", "password", "username"],
          properties: {
            email: { type: "string" },
            password: { type: "string" },
            username: { type: "string" },
            displayName: { type: "string" },
          },
        },
      },
    },
    AuthRegister
  );

  done();
}
