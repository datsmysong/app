import AsyncStorage from "@react-native-async-storage/async-storage";
import { createClient } from "@supabase/supabase-js";
import { Database } from "commons/database-types";
import { Platform } from "react-native";
import "react-native-url-polyfill/auto";
// import * as SecureStore from 'expo-secure-store';
// var aesjs = require('aes-js');

// https://github.com/supabase/supabase-js/issues/786
// Bug with classical AsyncStorage, so I use this one

class SupabaseStorage {
  async getItem(key: string) {
    if (Platform.OS === "web") {
      if (typeof localStorage === "undefined") {
        return null;
      }
      return localStorage.getItem(key);
    }
    return AsyncStorage.getItem(key);
  }
  async removeItem(key: string) {
    if (Platform.OS === "web") {
      return localStorage.removeItem(key);
    }
    return AsyncStorage.removeItem(key);
  }
  async setItem(key: string, value: string) {
    if (Platform.OS === "web") {
      return localStorage.setItem(key, value);
    }
    return AsyncStorage.setItem(key, value);
  }
}

/**
 * Earlier versions also copied the session into a cookie every page script on
 * the domain could read. The API reads it no more: drop the copies left over.
 * Written without a path, each copy took the folder of the page it was
 * written on, and is only visible there: so this runs for every page the app
 * shows, `pathname`, and also expires the names supabase-js stores under,
 * which the router may show before the address bar changes.
 */
export function forgetSessionCookies(pathname?: string) {
  if (Platform.OS !== "web" || typeof document === "undefined") return;
  const storageKey = `sb-${new URL(process.env.EXPO_PUBLIC_SUPABASE_URL ?? "http://unset").hostname.split(".")[0]}-auth-token`;
  const visible = document.cookie
    .split(";")
    .map((cookie) => cookie.split("=")[0].trim())
    .filter((name) => name.startsWith("sb-"));
  const names = new Set([
    ...visible,
    storageKey,
    `${storageKey}-code-verifier`,
    `${storageKey}-user`,
  ]);
  const segments = (pathname ?? window.location.pathname)
    .split("/")
    .filter(Boolean);
  const paths = ["/", ...segments.map((_, i) => "/" + segments.slice(0, i + 1).join("/"))];
  for (const name of names) {
    for (const path of paths) {
      const expired = `${name}=; Max-Age=0; Path=${path}`;
      document.cookie = expired;
      document.cookie = `${expired}; Domain=.datsmysong.app`;
    }
  }
}

forgetSessionCookies();

const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL;
const supabaseAnonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error("Missing env variables for Supabase");
}

export const supabase = createClient<Database>(supabaseUrl, supabaseAnonKey, {
  auth: {
    // storage: new LargeSecureStore(),
    storage: new SupabaseStorage(),
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: true,
    flowType: "pkce",
  },
});
