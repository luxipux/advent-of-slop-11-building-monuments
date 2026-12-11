// Procedural Carrara marble: veins are computed from 3D noise, so there are no image files.
import * as THREE from 'three';

type MarbleOptions = {
  base: number;
  vein: number;
  veinStrength: number;
  roughness: number;
  scar?: number;
  /** Dark fracture lines with a bright lip: a chunk that has taken its first hit. */
  cracked?: boolean;
  engraving?: { map: THREE.Texture; rect: THREE.Vector4; front: number };
};

const noise = /* glsl */ `
float h3(vec3 p){ p = fract(p*0.3183099+vec3(.1,.2,.3)); p *= 17.0; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }
float n3(vec3 x){ vec3 i=floor(x), f=fract(x); f=f*f*(3.0-2.0*f);
  return mix(mix(mix(h3(i),h3(i+vec3(1,0,0)),f.x), mix(h3(i+vec3(0,1,0)),h3(i+vec3(1,1,0)),f.x),f.y),
             mix(mix(h3(i+vec3(0,0,1)),h3(i+vec3(1,0,1)),f.x), mix(h3(i+vec3(0,1,1)),h3(i+vec3(1,1,1)),f.x),f.y), f.z); }
float fbm(vec3 p){ float a=0.5, s=0.0; for(int i=0;i<5;i++){ s+=a*n3(p); p*=2.03; a*=0.5; } return s; }
`;

export function marble(o: MarbleOptions): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: o.roughness, metalness: 0 });
  const uniforms: Record<string, THREE.IUniform> = {
    uBase: { value: new THREE.Color(o.base) },
    uVein: { value: new THREE.Color(o.vein) },
    uStrength: { value: o.veinStrength },
    uScar: { value: new THREE.Color(o.scar ?? o.base) },
    uEng: { value: o.engraving?.map ?? null },
    uRect: { value: o.engraving?.rect ?? new THREE.Vector4() },
    uFront: { value: o.engraving?.front ?? 0 },
  };
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 marblePos; attribute float isCut; varying vec3 vMarble; varying float vCut;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvMarble = marblePos; vCut = isCut;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vMarble; varying float vCut;
uniform vec3 uBase, uVein, uScar; uniform float uStrength, uFront; uniform vec4 uRect;
${o.engraving ? 'uniform sampler2D uEng;' : ''}
${noise}`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
{
  vec3 p = vMarble;
  float warp = fbm(p*1.3);
  float a = 1.0 - abs(sin((p.x*0.9 + p.y*1.7 + p.z*0.8 + warp*4.2)*2.1));
  float b = 1.0 - abs(sin((p.x*-1.9 + p.y*0.8 + p.z*1.2 + fbm(p*2.6+7.0)*5.0)*2.7));
  float veins = pow(a, 9.0)*0.85 + pow(b, 22.0)*0.55;
  veins *= smoothstep(0.25, 0.75, fbm(p*0.9+3.0));
  float cloud = fbm(p*3.1);
  vec3 col = mix(uBase, uVein, clamp(veins*uStrength*1.7 + (cloud-0.5)*0.35*uStrength, 0.0, 1.0));
  col *= 0.96 + 0.08*n3(p*38.0);
  if (vCut > 0.5) col = mix(col, uScar, 0.55) * (0.9 + 0.18*n3(p*21.0));
  ${
    o.engraving
      ? `if (vCut < 0.5 && p.z > uFront - 0.012) {
    vec2 uv = (p.xy - uRect.xy) / uRect.zw;
    if (uv.x > 0.0 && uv.x < 1.0 && uv.y > 0.0 && uv.y < 1.0) {
      float e = texture2D(uEng, uv).a;
      float lip = texture2D(uEng, uv + vec2(-0.004, 0.009)).a;
      col = mix(col, vec3(0.19, 0.12, 0.05), e*0.94);
      col += vec3(0.22) * clamp(lip - e, 0.0, 1.0);
    }
  }`
      : ''
  }
  ${
    o.cracked
      ? `float kink = (n3(p*4.5) - 0.5)*0.24 + (n3(p*17.0) - 0.5)*0.07;
  float la = dot(p, vec3(1.15, 1.75, 0.6)) + kink;
  float lb = dot(p, vec3(-2.05, 0.85, 0.5)) - kink*1.3;
  float da = abs(fract(la) - 0.5) / max(fwidth(la), 0.0005);
  float db = abs(fract(lb) - 0.5) / max(fwidth(lb), 0.0005) * 1.6;
  float px = min(da, db);
  col *= 0.92;
  col = mix(col, vec3(0.13, 0.09, 0.06), 1.0 - smoothstep(0.7, 1.9, px));
  col += vec3(0.3, 0.23, 0.11) * (smoothstep(1.9, 2.6, px) - smoothstep(3.2, 4.4, px));`
      : ''
  }
  diffuseColor.rgb *= col;
}`,
      );
  };
  m.customProgramCacheKey = () => (o.engraving ? 'marble-engraved' : o.cracked ? 'marble-cracked' : 'marble');
  return m;
}

export function engravingTexture(label: string, width: number, height: number): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.height = 512;
  c.width = Math.round((512 * width) / height);
  const g = c.getContext('2d')!;
  g.strokeStyle = 'rgba(0,0,0,0.55)';
  g.lineWidth = 7;
  g.beginPath();
  g.roundRect(70, 70, c.width - 140, c.height - 140, 46);
  g.stroke();
  g.fillStyle = '#000';
  g.textAlign = 'center';
  g.textBaseline = 'alphabetic';
  const size = label.length > 1 ? 218 : 300;
  g.font = `600 ${size}px "Cormorant Garamond", Georgia, "Times New Roman", serif`;
  const m = g.measureText(label);
  g.fillText(label, c.width / 2, c.height / 2 + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2);
  const t = new THREE.CanvasTexture(c);
  t.anisotropy = 8;
  return t;
}

/** The brass plaque on the pedestal. */
export function plaque(): { texture: THREE.CanvasTexture; draw: (count: number, unveiled: boolean) => void } {
  const c = document.createElement('canvas');
  c.width = 1280;
  c.height = 320;
  const g = c.getContext('2d')!;
  const texture = new THREE.CanvasTexture(c);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  const draw = (count: number, unveiled: boolean) => {
    const grad = g.createLinearGradient(0, 0, c.width, c.height);
    grad.addColorStop(0, '#8a6a34');
    grad.addColorStop(0.45, '#d4b574');
    grad.addColorStop(1, '#82622e');
    g.fillStyle = grad;
    g.fillRect(0, 0, c.width, c.height);
    g.strokeStyle = '#3d2c10';
    g.lineWidth = 6;
    g.strokeRect(18, 18, c.width - 36, c.height - 36);
    g.fillStyle = '#2a1d07';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const line = (text: string, y: number, font: string) => {
      g.font = font;
      g.fillText(text, c.width / 2, y, c.width - 90);
    };
    const serif = 'Georgia, "Times New Roman", serif';
    const saved = `Ctrl+Z saved you ${count} ${count === 1 ? 'time' : 'times'}.`;
    if (unveiled) {
      line('To the one who never asked:', 88, `italic 70px ${serif}`);
      line('“Are you sure?”', 172, `italic 70px ${serif}`);
      line(saved, 258, `46px ${serif}`);
    } else {
      line('IN GRATITUDE', 105, `600 66px ${serif}`);
      line(saved, 215, `64px ${serif}`);
    }
    texture.needsUpdate = true;
  };
  return { texture, draw };
}
