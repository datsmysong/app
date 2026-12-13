import { FastifyInstance } from "fastify";
import { signInRouteOptions } from "./lib/security";
import AuthCallbackGET, { signInCallbackSchema } from "./route/AuthCallbackGET";
import AuthRedirectionGET, {
  redirectionPageOptions,
} from "./route/AuthRedirectionGET";
import AuthRegisterPOST, { registerSchema } from "./route/AuthRegisterPOST";

// All routes prefixed with /auth
export default function authRoutes(
  server: FastifyInstance,
  opts: unknown,
  done: () => void
) {
  server.get(
    "/callback",
    { ...signInRouteOptions, schema: signInCallbackSchema },
    AuthCallbackGET
  );
  server.get("/redirection", redirectionPageOptions, AuthRedirectionGET);
  server.post(
    "/register",
    { ...signInRouteOptions, schema: registerSchema },
    AuthRegisterPOST
  );

  done();
}
