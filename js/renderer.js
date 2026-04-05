// ============================================================
//  WEBGL2 RENDERER
// ============================================================
class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', {
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
      stencil: false,
      preserveDrawingBuffer: true,
    });
    if (!gl) throw new Error('WebGL2 not supported');
    this.gl = gl;

    this.drawCalls = 0;
    this.triCount = 0;
    this.cloudsEnabled = true;

    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.clearColor(0, 0, 0, 1);

    this.mainProgram = this._createProgram('vs-main', 'fs-main');
    this.skyProgram = this._createProgram('vs-sky', 'fs-sky');
    this.waterProgram = this._createProgram('vs-water', 'fs-water');
    this.shadowProgram = this._createProgram('vs-shadow', 'fs-shadow');

    this._cacheUniforms(this.mainProgram, [
      'uView','uProj','uSunDir','uSunColor','uAmbient',
      'uCamPos','uFogColor','uFogNear','uFogFar','uInstanced',
      'uLightVP','uShadowMap','uShadowEnabled'
    ]);
    this._cacheUniforms(this.skyProgram, [
      'uSkyTop','uSkyHorizon','uSunDir','uInvViewProj','uCamPos','uTime','uCloudsOn'
    ]);
    this._cacheUniforms(this.waterProgram, [
      'uView','uProj','uSunDir','uCamPos','uFogColor','uFogNear','uFogFar','uTime'
    ]);
    this._cacheUniforms(this.shadowProgram, [
      'uLightVP','uInstanced'
    ]);

    // Shadow map
    this.shadowSize = 2048;
    this._initShadowMap();

    // Fullscreen quad for sky
    this.skyVAO = gl.createVertexArray();
    gl.bindVertexArray(this.skyVAO);
    const quad = new Float32Array([-1,-1, 1,-1, -1,1, 1,1]);
    const qb = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, qb);
    gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    this.resize();
  }

  _initShadowMap() {
    const gl = this.gl;
    const size = this.shadowSize;

    // Color attachment (unused but needed for FBO completeness on some drivers)
    this._shadowColorTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this._shadowColorTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, size, size, 0, gl.RED, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

    // Depth texture — this is what we sample in the main shader
    this.shadowTexture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.shadowTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT32F, size, size, 0, gl.DEPTH_COMPONENT, gl.FLOAT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    this.shadowFBO = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFBO);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this._shadowColorTex, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.shadowTexture, 0);

    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      console.error('Shadow FBO incomplete:', status);
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  beginShadowPass(lightVP) {
    const gl = this.gl;
    this._lightVP = lightVP;

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFBO);
    gl.viewport(0, 0, this.shadowSize, this.shadowSize);
    gl.clear(gl.DEPTH_BUFFER_BIT | gl.COLOR_BUFFER_BIT);

    gl.useProgram(this.shadowProgram);
    gl.uniformMatrix4fv(this.shadowProgram.uniforms.uLightVP, false, lightVP);

    // Render both faces so terrain shadows work from any sun angle
    gl.disable(gl.CULL_FACE);

    // Polygon offset to reduce shadow acne
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(2.0, 4.0);
  }

  endShadowPass() {
    const gl = this.gl;
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.enable(gl.CULL_FACE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
  }

  drawShadowMesh(mesh) {
    const gl = this.gl;
    gl.uniform1i(this.shadowProgram.uniforms.uInstanced, 0);
    gl.bindVertexArray(mesh.vao);
    if (mesh.indexCount) {
      gl.drawElements(gl.TRIANGLES, mesh.indexCount, gl.UNSIGNED_INT, 0);
    } else {
      gl.drawArrays(gl.TRIANGLES, 0, mesh.vertexCount);
    }
    gl.bindVertexArray(null);
  }

  drawShadowInstanced(mesh, count) {
    if (count === 0) return;
    const gl = this.gl;
    gl.uniform1i(this.shadowProgram.uniforms.uInstanced, 1);
    gl.bindVertexArray(mesh.vao);
    if (mesh.indexCount) {
      gl.drawElementsInstanced(gl.TRIANGLES, mesh.indexCount, gl.UNSIGNED_INT, 0, count);
    } else {
      gl.drawArraysInstanced(gl.TRIANGLES, 0, mesh.vertexCount, count);
    }
    gl.bindVertexArray(null);
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio, 2);
    this.canvas.width = window.innerWidth * dpr;
    this.canvas.height = window.innerHeight * dpr;
    this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    this.aspect = this.canvas.width / this.canvas.height;
  }

  _createShader(id, type) {
    const gl = this.gl;
    const shader = gl.createShader(type);
    gl.shaderSource(shader, document.getElementById(id).textContent.trim());
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.error(id, gl.getShaderInfoLog(shader));
    }
    return shader;
  }

  _createProgram(vsId, fsId) {
    const gl = this.gl;
    const prog = gl.createProgram();
    gl.attachShader(prog, this._createShader(vsId, gl.VERTEX_SHADER));
    gl.attachShader(prog, this._createShader(fsId, gl.FRAGMENT_SHADER));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      console.error(gl.getProgramInfoLog(prog));
    }
    prog.uniforms = {};
    return prog;
  }

  _cacheUniforms(prog, names) {
    const gl = this.gl;
    for (const n of names) {
      prog.uniforms[n] = gl.getUniformLocation(prog, n);
    }
  }

  beginFrame() {
    this.drawCalls = 0;
    this.triCount = 0;
    this.gl.clear(this.gl.COLOR_BUFFER_BIT | this.gl.DEPTH_BUFFER_BIT);
  }

  drawSky(camera, sun, time) {
    const gl = this.gl;
    gl.useProgram(this.skyProgram);
    gl.depthMask(false);

    const u = this.skyProgram.uniforms;
    const invVP = mat4.create();
    const vp = mat4.create();
    mat4.multiply(vp, camera.projMatrix, camera.viewMatrix);
    mat4.invert(invVP, vp);

    gl.uniformMatrix4fv(u.uInvViewProj, false, invVP);
    gl.uniform3fv(u.uCamPos, camera.position);
    gl.uniform3fv(u.uSkyTop, sun.skyTop);
    gl.uniform3fv(u.uSkyHorizon, sun.skyHorizon);
    gl.uniform3fv(u.uSunDir, sun.direction);
    gl.uniform1f(u.uTime, time || 0);
    gl.uniform1f(u.uCloudsOn, this.cloudsEnabled ? 1.0 : 0.0);

    gl.bindVertexArray(this.skyVAO);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
    gl.depthMask(true);
  }

  setMainUniforms(camera, sun) {
    const gl = this.gl;
    gl.useProgram(this.mainProgram);
    const u = this.mainProgram.uniforms;
    gl.uniformMatrix4fv(u.uView, false, camera.viewMatrix);
    gl.uniformMatrix4fv(u.uProj, false, camera.projMatrix);
    gl.uniform3fv(u.uSunDir, sun.direction);
    gl.uniform3fv(u.uSunColor, sun.color);
    gl.uniform3fv(u.uAmbient, sun.ambient);
    gl.uniform3fv(u.uCamPos, camera.position);
    gl.uniform3fv(u.uFogColor, sun.fogColor);
    gl.uniform1f(u.uFogNear, sun.fogNear);
    gl.uniform1f(u.uFogFar, sun.fogFar);

    // Shadow map
    if (this._lightVP) {
      gl.uniform1i(u.uShadowEnabled, 1);
      gl.uniformMatrix4fv(u.uLightVP, false, this._lightVP);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.shadowTexture);
      gl.uniform1i(u.uShadowMap, 0);
    } else {
      gl.uniform1i(u.uShadowEnabled, 0);
    }
  }

  drawMesh(mesh) {
    const gl = this.gl;
    gl.uniform1i(this.mainProgram.uniforms.uInstanced, 0);
    gl.bindVertexArray(mesh.vao);
    if (mesh.indexCount) {
      gl.drawElements(gl.TRIANGLES, mesh.indexCount, gl.UNSIGNED_INT, 0);
      this.triCount += mesh.indexCount / 3;
    } else {
      gl.drawArrays(gl.TRIANGLES, 0, mesh.vertexCount);
      this.triCount += mesh.vertexCount / 3;
    }
    gl.bindVertexArray(null);
    this.drawCalls++;
  }

  drawInstanced(mesh, count) {
    if (count === 0) return;
    const gl = this.gl;
    gl.uniform1i(this.mainProgram.uniforms.uInstanced, 1);
    gl.bindVertexArray(mesh.vao);
    if (mesh.indexCount) {
      gl.drawElementsInstanced(gl.TRIANGLES, mesh.indexCount, gl.UNSIGNED_INT, 0, count);
      this.triCount += (mesh.indexCount / 3) * count;
    } else {
      gl.drawArraysInstanced(gl.TRIANGLES, 0, mesh.vertexCount, count);
      this.triCount += (mesh.vertexCount / 3) * count;
    }
    gl.bindVertexArray(null);
    this.drawCalls++;
  }

  drawWater(mesh, camera, sun, time) {
    const gl = this.gl;
    gl.useProgram(this.waterProgram);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.disable(gl.CULL_FACE);

    const u = this.waterProgram.uniforms;
    gl.uniformMatrix4fv(u.uView, false, camera.viewMatrix);
    gl.uniformMatrix4fv(u.uProj, false, camera.projMatrix);
    gl.uniform3fv(u.uSunDir, sun.direction);
    gl.uniform3fv(u.uCamPos, camera.position);
    gl.uniform3fv(u.uFogColor, sun.fogColor);
    gl.uniform1f(u.uFogNear, sun.fogNear);
    gl.uniform1f(u.uFogFar, sun.fogFar);
    gl.uniform1f(u.uTime, time);

    gl.bindVertexArray(mesh.vao);
    gl.drawElements(gl.TRIANGLES, mesh.indexCount, gl.UNSIGNED_INT, 0);
    gl.bindVertexArray(null);

    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.enable(gl.CULL_FACE);
    this.triCount += mesh.indexCount / 3;
    this.drawCalls++;
  }
}
