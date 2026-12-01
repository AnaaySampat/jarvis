/**
 * Handlers for the information tools: pure-network lookups (weather, news, search,
 * web pages, places, directions, QR codes, image generation) and the local clock/date.
 */

import * as http from "../http";
import { type Handler, httpCtxOf } from "./shared";

export const weather: Handler = (_spec, deps) => http.getWeather(httpCtxOf(deps));
export const news: Handler = (spec) => http.getNews(String(spec.topic ?? ""));
export const searchWeb: Handler = (spec, deps) =>
  http.webSearch(String(spec.query ?? ""), httpCtxOf(deps));
export const readWebpage: Handler = (spec) => http.readWebPage(String(spec.url ?? ""));
export const places: Handler = (spec, deps) =>
  http.findPlaces(String(spec.query ?? ""), httpCtxOf(deps));
export const directions: Handler = (spec, deps) =>
  http.getDirections(String(spec.destination ?? ""), httpCtxOf(deps));
export const qrCode: Handler = (spec) => http.makeQrCode(String(spec.text ?? ""));
export const generateImage: Handler = (spec, deps) =>
  http.generateImage(String(spec.prompt ?? ""), httpCtxOf(deps));

// Spoken: "It's 10:41 PM", not "10:41:23 PM".
export const time: Handler = () => ({
  ok: true,
  summary: `It's ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`,
});

export const day: Handler = () => ({
  ok: true,
  summary: `Today is ${new Date().toLocaleDateString(undefined, {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  })}.`,
});
