// ============================================================
//  MATH UTILITIES (no dependencies, zero allocation in hot path)
// ============================================================
const Math_PI = Math.PI;
const DEG = Math_PI / 180;

const _v3a = new Float32Array(3);
const _v3b = new Float32Array(3);

const vec3 = {
  create: () => new Float32Array(3),
  set: (o, x, y, z) => { o[0]=x; o[1]=y; o[2]=z; return o; },
  copy: (o, a) => { o[0]=a[0]; o[1]=a[1]; o[2]=a[2]; return o; },
  add: (o, a, b) => { o[0]=a[0]+b[0]; o[1]=a[1]+b[1]; o[2]=a[2]+b[2]; return o; },
  sub: (o, a, b) => { o[0]=a[0]-b[0]; o[1]=a[1]-b[1]; o[2]=a[2]-b[2]; return o; },
  scale: (o, a, s) => { o[0]=a[0]*s; o[1]=a[1]*s; o[2]=a[2]*s; return o; },
  scaleAndAdd: (o, a, b, s) => { o[0]=a[0]+b[0]*s; o[1]=a[1]+b[1]*s; o[2]=a[2]+b[2]*s; return o; },
  dot: (a, b) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2],
  len: (a) => Math.sqrt(a[0]*a[0]+a[1]*a[1]+a[2]*a[2]),
  normalize: (o, a) => { const l=1/Math.sqrt(a[0]*a[0]+a[1]*a[1]+a[2]*a[2]); o[0]=a[0]*l; o[1]=a[1]*l; o[2]=a[2]*l; return o; },
  cross: (o, a, b) => { o[0]=a[1]*b[2]-a[2]*b[1]; o[1]=a[2]*b[0]-a[0]*b[2]; o[2]=a[0]*b[1]-a[1]*b[0]; return o; },
  lerp: (o, a, b, t) => { o[0]=a[0]+(b[0]-a[0])*t; o[1]=a[1]+(b[1]-a[1])*t; o[2]=a[2]+(b[2]-a[2])*t; return o; },
};

const mat4 = {
  create: () => { const o = new Float32Array(16); o[0]=o[5]=o[10]=o[15]=1; return o; },
  identity: (o) => { o.fill(0); o[0]=o[5]=o[10]=o[15]=1; return o; },

  perspective: (o, fov, aspect, near, far) => {
    const f = 1.0 / Math.tan(fov / 2);
    const nf = 1 / (near - far);
    o.fill(0);
    o[0] = f / aspect;
    o[5] = f;
    o[10] = (far + near) * nf;
    o[11] = -1;
    o[14] = 2 * far * near * nf;
    return o;
  },

  lookAt: (o, eye, center, up) => {
    let z0 = eye[0]-center[0], z1 = eye[1]-center[1], z2 = eye[2]-center[2];
    let len = 1/Math.sqrt(z0*z0+z1*z1+z2*z2);
    z0*=len; z1*=len; z2*=len;
    let x0 = up[1]*z2-up[2]*z1, x1 = up[2]*z0-up[0]*z2, x2 = up[0]*z1-up[1]*z0;
    len = Math.sqrt(x0*x0+x1*x1+x2*x2);
    if (len) { len=1/len; x0*=len; x1*=len; x2*=len; }
    let y0 = z1*x2-z2*x1, y1 = z2*x0-z0*x2, y2 = z0*x1-z1*x0;
    o[0]=x0;o[1]=y0;o[2]=z0;o[3]=0;
    o[4]=x1;o[5]=y1;o[6]=z1;o[7]=0;
    o[8]=x2;o[9]=y2;o[10]=z2;o[11]=0;
    o[12]=-(x0*eye[0]+x1*eye[1]+x2*eye[2]);
    o[13]=-(y0*eye[0]+y1*eye[1]+y2*eye[2]);
    o[14]=-(z0*eye[0]+z1*eye[1]+z2*eye[2]);
    o[15]=1;
    return o;
  },

  multiply: (o, a, b) => {
    const a00=a[0],a01=a[1],a02=a[2],a03=a[3],
          a10=a[4],a11=a[5],a12=a[6],a13=a[7],
          a20=a[8],a21=a[9],a22=a[10],a23=a[11],
          a30=a[12],a31=a[13],a32=a[14],a33=a[15];
    let b0,b1,b2,b3;
    b0=b[0];b1=b[1];b2=b[2];b3=b[3];
    o[0]=b0*a00+b1*a10+b2*a20+b3*a30;o[1]=b0*a01+b1*a11+b2*a21+b3*a31;
    o[2]=b0*a02+b1*a12+b2*a22+b3*a32;o[3]=b0*a03+b1*a13+b2*a23+b3*a33;
    b0=b[4];b1=b[5];b2=b[6];b3=b[7];
    o[4]=b0*a00+b1*a10+b2*a20+b3*a30;o[5]=b0*a01+b1*a11+b2*a21+b3*a31;
    o[6]=b0*a02+b1*a12+b2*a22+b3*a32;o[7]=b0*a03+b1*a13+b2*a23+b3*a33;
    b0=b[8];b1=b[9];b2=b[10];b3=b[11];
    o[8]=b0*a00+b1*a10+b2*a20+b3*a30;o[9]=b0*a01+b1*a11+b2*a21+b3*a31;
    o[10]=b0*a02+b1*a12+b2*a22+b3*a32;o[11]=b0*a03+b1*a13+b2*a23+b3*a33;
    b0=b[12];b1=b[13];b2=b[14];b3=b[15];
    o[12]=b0*a00+b1*a10+b2*a20+b3*a30;o[13]=b0*a01+b1*a11+b2*a21+b3*a31;
    o[14]=b0*a02+b1*a12+b2*a22+b3*a32;o[15]=b0*a03+b1*a13+b2*a23+b3*a33;
    return o;
  },

  invert: (o, a) => {
    const a00=a[0],a01=a[1],a02=a[2],a03=a[3],
          a10=a[4],a11=a[5],a12=a[6],a13=a[7],
          a20=a[8],a21=a[9],a22=a[10],a23=a[11],
          a30=a[12],a31=a[13],a32=a[14],a33=a[15];
    const b00=a00*a11-a01*a10, b01=a00*a12-a02*a10,
          b02=a00*a13-a03*a10, b03=a01*a12-a02*a11,
          b04=a01*a13-a03*a11, b05=a02*a13-a03*a12,
          b06=a20*a31-a21*a30, b07=a20*a32-a22*a30,
          b08=a20*a33-a23*a30, b09=a21*a32-a22*a31,
          b10=a21*a33-a23*a31, b11=a22*a33-a23*a32;
    let det = b00*b11-b01*b10+b02*b09+b03*b08-b04*b07+b05*b06;
    if (!det) return null;
    det = 1.0 / det;
    o[0]=(a11*b11-a12*b10+a13*b09)*det;
    o[1]=(a02*b10-a01*b11-a03*b09)*det;
    o[2]=(a31*b05-a32*b04+a33*b03)*det;
    o[3]=(a22*b04-a21*b05-a23*b03)*det;
    o[4]=(a12*b08-a10*b11-a13*b07)*det;
    o[5]=(a00*b11-a02*b08+a03*b07)*det;
    o[6]=(a32*b02-a30*b05-a33*b01)*det;
    o[7]=(a20*b05-a22*b02+a23*b01)*det;
    o[8]=(a10*b10-a11*b08+a13*b06)*det;
    o[9]=(a01*b08-a00*b10-a03*b06)*det;
    o[10]=(a30*b04-a31*b02+a33*b00)*det;
    o[11]=(a21*b02-a20*b04-a23*b00)*det;
    o[12]=(a11*b07-a10*b09-a12*b06)*det;
    o[13]=(a00*b09-a01*b07+a02*b06)*det;
    o[14]=(a31*b01-a30*b03-a32*b00)*det;
    o[15]=(a20*b03-a21*b01+a22*b00)*det;
    return o;
  },

  translate: (o, a, v) => {
    const x=v[0],y=v[1],z=v[2];
    o[0]=a[0];o[1]=a[1];o[2]=a[2];o[3]=a[3];
    o[4]=a[4];o[5]=a[5];o[6]=a[6];o[7]=a[7];
    o[8]=a[8];o[9]=a[9];o[10]=a[10];o[11]=a[11];
    o[12]=a[0]*x+a[4]*y+a[8]*z+a[12];
    o[13]=a[1]*x+a[5]*y+a[9]*z+a[13];
    o[14]=a[2]*x+a[6]*y+a[10]*z+a[14];
    o[15]=a[3]*x+a[7]*y+a[11]*z+a[15];
    return o;
  },

  fromTranslation: (o, v) => {
    o[0]=1;o[1]=0;o[2]=0;o[3]=0;
    o[4]=0;o[5]=1;o[6]=0;o[7]=0;
    o[8]=0;o[9]=0;o[10]=1;o[11]=0;
    o[12]=v[0];o[13]=v[1];o[14]=v[2];o[15]=1;
    return o;
  },

  fromScaling: (o, v) => {
    o.fill(0);
    o[0]=v[0];o[5]=v[1];o[10]=v[2];o[15]=1;
    return o;
  },

  ortho: (o, left, right, bottom, top, near, far) => {
    const lr = 1 / (left - right);
    const bt = 1 / (bottom - top);
    const nf = 1 / (near - far);
    o.fill(0);
    o[0] = -2 * lr;
    o[5] = -2 * bt;
    o[10] = 2 * nf;
    o[12] = (left + right) * lr;
    o[13] = (top + bottom) * bt;
    o[14] = (far + near) * nf;
    o[15] = 1;
    return o;
  },
};
