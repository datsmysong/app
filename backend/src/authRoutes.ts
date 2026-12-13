import { FastifyInstance } from "fastify";
import { signInPageOptions, signInRouteOptions } from "./lib/security";
import AuthCallbackGET from "./route/AuthCallbackGET";
import AuthRedirectionGET from "./route/AuthRedirectionGET";
import AuthRegisterPOST, { registerSchema } from "./route/AuthRegisterPOST";

// All routes prefixed with /auth
export default function authRoutes(
  server: FastifyInstance,
  opts: unknown,
  done: () => void
) {
  server.get("/callback", signInRouteOptions, AuthCallbackGET);
  server.get("/redirection", signInPageOptions, AuthRedirectionGET);
  server.post(
    "/register",
    { ...signInRouteOptions, schema: registerSchema },
    AuthRegisterPOST
  );

  done();
}
