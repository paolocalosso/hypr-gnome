/**
 * Cor do bordo tirada do papel de parede: o Hypr Paper grava a cor de destaque de cada
 * monitor em `monitor-colors`, por geometria ("1920x1080@0,0") e por índice da esquerda
 * para a direita ("idx:0"). Vale a geometria; sem ela, o índice; sem nada, null.
 */
import { describe, expect, test } from "bun:test";

import { pickWallpaperBorderColor } from "@domain/appearance/wallpaperBorderColor";

const left = { x: 0, y: 0, width: 1920, height: 1080 };
const center = { x: 1920, y: 0, width: 2560, height: 1440 };
const monitors = [center, left];

describe("pickWallpaperBorderColor", () => {
  test("usa a cor da geometria do monitor", () => {
    const json = JSON.stringify({ "2560x1440@1920,0": [29, 151, 129], "idx:1": [1, 2, 3] });
    expect(pickWallpaperBorderColor(json, center, monitors)).toBe("rgb(29, 151, 129)");
  });

  test("sem a geometria, usa o índice da esquerda para a direita", () => {
    const json = JSON.stringify({ "idx:0": [10, 20, 30], "idx:1": [200, 100, 50] });
    expect(pickWallpaperBorderColor(json, center, monitors)).toBe("rgb(200, 100, 50)");
    expect(pickWallpaperBorderColor(json, left, monitors)).toBe("rgb(10, 20, 30)");
  });

  test("limita e arredonda os canais", () => {
    const json = JSON.stringify({ "1920x1080@0,0": [300, -4, 12.6] });
    expect(pickWallpaperBorderColor(json, left, monitors)).toBe("rgb(255, 0, 13)");
  });

  test("JSON inválido, vazio ou sem cor do monitor dá null", () => {
    expect(pickWallpaperBorderColor("não é json", left, monitors)).toBeNull();
    expect(pickWallpaperBorderColor("{}", left, monitors)).toBeNull();
    expect(pickWallpaperBorderColor(JSON.stringify({ "idx:0": "red" }), left, monitors)).toBeNull();
  });
});
