// Recodificação na placa (ponte do PS5 1.2) — incluído em ponte.c (usa registrar_log, enviar_* e json_*).
//
// Quando a imagem do PS5 não pode ir para quem joga do jeito que chegou (H.265 para quem só decodifica
// H.264, 720p pedido, rede que não leva os 15–20 Mbps da sessão), a página decodificava uma cópia no
// Chrome e codificava de novo com o codificador do Chrome: 11,5 ms por quadro na mediana, 25 ms em 1 de
// 10 e 38 ms nos piores (relatórios de 26/11 a 04/12), com o jogo disputando a placa. Aqui a própria
// ponte faz isso, sem sair da placa: o NVDEC decodifica e já reduz para o tamanho pedido, e o NVENC
// codifica com os mesmos ajustes da ponte do PC (H.264 High, ULTRA_LOW_LATENCY, CBR com buffer de 2
// quadros, sem quadros B, 1 referência, quadro-chave só quando pedem).
//
// Para a página isto é uma segunda fonte, como a do PC direto (banda e tamanho mudam daqui):
//   de lá para cá: recod {altura, kbps}, recod-banda {kbps}, recod-chave, recod-parar
//   daqui para lá: texto recod {largura, altura, kbps, qps, ms} quando o codificador abre (ou muda de
//   tamanho) e recod-saiu {erro} quando não deu (a página volta a codificar no Chrome); binário tipo 4
//   (quadro H.264 Annex B; marcas bit1 = quadro-chave) e tipo 5 (SPS/PPS)
//
// Uma linha só (recod_thread) é dona do CUDA, do NVDEC e do NVENC. O chiaki entrega os quadros em
// video_cb (recod_entregar), que só copia para a fila: a sessão do PS5 nunca espera pela placa.
#include <ffnvcodec/dynlink_loader.h>
#include <ffnvcodec/nvEncodeAPI.h>

#define RECOD_FILA 24          // quadros esperando a placa (~0,4 s a 60 qps): passou disso, a placa travou
#define RECOD_MIN_KBPS 500
#define RECOD_MAX_KBPS 60000

typedef struct RecodQuadro { uint8_t *dados; size_t tam; double chegou; struct RecodQuadro *prox; } RecodQuadro;

static CRITICAL_SECTION travaRecod;
static RecodQuadro *recodIni = NULL, *recodFim = NULL;
static int recodNaFila = 0;
static HANDLE recodAcordar = NULL;          // fila andou ou pedido novo
static HANDLE recodLinha = NULL;
static volatile LONG recodLigado = 0;       // a página quer a imagem recodificada
static volatile LONG recodAltura = 720;     // o tamanho pedido (altura; a largura segue a proporção)
static volatile LONG recodKbps = 6000;
static volatile LONG recodIdr = 0;
static volatile LONG recodH265 = 0;         // o que o PS5 manda (o parser precisa saber)
static volatile LONG recodQps = 60;
static uint32_t seqRecod = 0;
static uint8_t *recodCab = NULL;            // o último SPS/PPS (para a página que recarrega)
static size_t recodCabTam = 0;
static char recodJson[256] = "";            // o último "recod" (idem)

// saída: a página (normal) ou um arquivo (--teste-recod)
static FILE *recodArquivo = NULL;
static void recod_saida(uint8_t tipo, bool chave, const uint8_t *d, size_t n)
{
	if(recodArquivo) { fwrite(d, 1, n, recodArquivo); return; }
	enviar_binario(tipo, chave ? 2 : 0, 0, tipo == 4 ? ++seqRecod : 0, d, n);
}

static void recod_texto(const char *json)
{
	if(recodArquivo) { registrar_log("[recod] %s", json); return; }
	enviar_texto(json);
}

// ------------------------------------------------------------------ a fila (chiaki -> placa)
static void recod_limpar_fila(void)
{
	EnterCriticalSection(&travaRecod);
	while(recodIni) { RecodQuadro *q = recodIni; recodIni = q->prox; free(q->dados); free(q); }
	recodFim = NULL;
	recodNaFila = 0;
	LeaveCriticalSection(&travaRecod);
}

static double recod_agora(void)
{
	static LARGE_INTEGER f = { 0 };
	if(!f.QuadPart) QueryPerformanceFrequency(&f);
	LARGE_INTEGER c;
	QueryPerformanceCounter(&c);
	return (double)c.QuadPart * 1000.0 / (double)f.QuadPart;
}

// o cabeçalho e os quadros do PS5, do jeito que chegaram (chamado da linha do chiaki)
static void recod_entregar(const uint8_t *buf, size_t tam)
{
	if(!recodLigado || !tam) return;
	RecodQuadro *q = malloc(sizeof(RecodQuadro));
	if(!q) return;
	q->dados = malloc(tam);
	if(!q->dados) { free(q); return; }
	memcpy(q->dados, buf, tam);
	q->tam = tam;
	q->chegou = recod_agora();
	q->prox = NULL;
	bool cheia = false;
	EnterCriticalSection(&travaRecod);
	if(recodNaFila >= RECOD_FILA) cheia = true;
	else
	{
		if(recodFim) recodFim->prox = q; else recodIni = q;
		recodFim = q;
		recodNaFila++;
	}
	LeaveCriticalSection(&travaRecod);
	if(cheia) { free(q->dados); free(q); }
	SetEvent(recodAcordar);
}

// ------------------------------------------------------------------ a placa
typedef struct {
	CudaFunctions *cu;
	CuvidFunctions *cv;
	NV_ENCODE_API_FUNCTION_LIST nv;
	CUcontext ctx;
	CUvideoctxlock trava;
	CUvideoparser parser;
	CUvideodecoder dec;
	CUVIDEOFORMAT fmt;          // o do PS5 (sequence_cb)
	int tw, th;                 // o tamanho que sai (o do codificador)
	int alturaPedida;
	void *enc;
	NV_ENC_INITIALIZE_PARAMS ip;
	NV_ENC_CONFIG cfg;
	NV_ENC_OUTPUT_PTR bs;
	NV_ENC_REGISTERED_PTR reg;
	CUdeviceptr buf;            // NV12 do tamanho de saída (a entrada do NVENC)
	size_t pitch;
	int kbps, qps;
	bool erro;
	char motivo[64];
	// para o log a cada 10 s
	int quadros, chaves, ignorados;
	double somaMs, maxMs, somaCod, maxCod;
	double chegouAtual;         // a hora em que o quadro sendo decodificado chegou do chiaki
	bool esperaChave;           // a fila estourou: só a partir do próximo quadro-chave do PS5
} Recod;

static void recod_falhou(Recod *r, const char *motivo)
{
	if(!r->erro) registrar_log("[recod] falhou: %s", motivo);
	r->erro = true;
	snprintf(r->motivo, sizeof(r->motivo), "%s", motivo);
}

static void recod_fechar_codificador(Recod *r)
{
	if(r->enc)
	{
		if(r->reg) r->nv.nvEncUnregisterResource(r->enc, r->reg);
		if(r->bs) r->nv.nvEncDestroyBitstreamBuffer(r->enc, r->bs);
		r->nv.nvEncDestroyEncoder(r->enc);
	}
	r->enc = NULL;
	r->reg = NULL;
	r->bs = NULL;
	if(r->buf) { r->cu->cuMemFree(r->buf); r->buf = 0; }
}

// o tamanho de saída: a altura pedida (sem passar da do PS5), a largura pela proporção, os dois pares
static void recod_tamanho(Recod *r, int *w, int *h)
{
	int sw = r->fmt.display_area.right - r->fmt.display_area.left;
	int sh = r->fmt.display_area.bottom - r->fmt.display_area.top;
	if(sw <= 0 || sh <= 0) { sw = (int)r->fmt.coded_width; sh = (int)r->fmt.coded_height; }
	int a = r->alturaPedida > 0 && r->alturaPedida < sh ? r->alturaPedida : sh;
	*h = a & ~1;
	*w = ((int)((double)sw * a / sh + 0.5)) & ~1;
}

static bool recod_abrir_codificador(Recod *r)
{
	recod_fechar_codificador(r);
	if(r->cu->cuMemAllocPitch(&r->buf, &r->pitch, (size_t)r->tw, (size_t)r->th * 3 / 2, 16) != CUDA_SUCCESS) { recod_falhou(r, "memoria"); return false; }
	NV_ENC_OPEN_ENCODE_SESSION_EX_PARAMS op;
	memset(&op, 0, sizeof(op));
	op.version = NV_ENC_OPEN_ENCODE_SESSION_EX_PARAMS_VER;
	op.device = r->ctx;
	op.deviceType = NV_ENC_DEVICE_TYPE_CUDA;
	op.apiVersion = NVENCAPI_VERSION;
	NVENCSTATUS st = r->nv.nvEncOpenEncodeSessionEx(&op, &r->enc);
	if(st != NV_ENC_SUCCESS) { registrar_log("[recod] nvEncOpenEncodeSessionEx %d", st); r->enc = NULL; recod_falhou(r, "nvenc-sessao"); return false; }

	NV_ENC_PRESET_CONFIG pc;
	memset(&pc, 0, sizeof(pc));
	pc.version = NV_ENC_PRESET_CONFIG_VER;
	pc.presetCfg.version = NV_ENC_CONFIG_VER;
	GUID preset = NV_ENC_PRESET_P3_GUID;
	st = r->nv.nvEncGetEncodePresetConfigEx(r->enc, NV_ENC_CODEC_H264_GUID, preset, NV_ENC_TUNING_INFO_ULTRA_LOW_LATENCY, &pc);
	if(st != NV_ENC_SUCCESS) { registrar_log("[recod] nvEncGetEncodePresetConfigEx %d", st); recod_falhou(r, "nvenc-preset"); return false; }
	r->cfg = pc.presetCfg;
	NV_ENC_CONFIG *c = &r->cfg;
	c->profileGUID = NV_ENC_H264_PROFILE_HIGH_GUID;
	c->gopLength = NVENC_INFINITE_GOPLENGTH;
	c->frameIntervalP = 1;
	c->rcParams.rateControlMode = NV_ENC_PARAMS_RC_CBR;
	c->rcParams.averageBitRate = (uint32_t)r->kbps * 1000u;
	c->rcParams.maxBitRate = c->rcParams.averageBitRate;
	c->rcParams.vbvBufferSize = c->rcParams.averageBitRate / (uint32_t)r->qps * 2u;
	c->rcParams.vbvInitialDelay = c->rcParams.vbvBufferSize;
	NV_ENC_CONFIG_H264 *h = &c->encodeCodecConfig.h264Config;
	h->idrPeriod = NVENC_INFINITE_GOPLENGTH;
	h->repeatSPSPPS = 1;
	h->outputAUD = 0;
	h->maxNumRefFrames = 1;
	// as cores como o PS5 mandou (sem etiqueta lá, sem etiqueta aqui: o decodificador de quem joga
	// supõe o mesmo que suporia com a imagem repassada) e "nada fora de ordem" (o decodificador da
	// placa do Chrome segura quadros sem isso)
	NV_ENC_CONFIG_H264_VUI_PARAMETERS *u = &h->h264VUIParameters;
	u->videoSignalTypePresentFlag = 1;
	u->videoFormat = NV_ENC_VUI_VIDEO_FORMAT_UNSPECIFIED;
	u->videoFullRangeFlag = r->fmt.video_signal_description.video_full_range_flag;
	unsigned cp = r->fmt.video_signal_description.color_primaries, tc = r->fmt.video_signal_description.transfer_characteristics,
		mc = r->fmt.video_signal_description.matrix_coefficients;
	if(cp != 2 || tc != 2 || mc != 2)
	{
		u->colourDescriptionPresentFlag = 1;
		u->colourPrimaries = (NV_ENC_VUI_COLOR_PRIMARIES)cp;
		u->transferCharacteristics = (NV_ENC_VUI_TRANSFER_CHARACTERISTIC)tc;
		u->colourMatrix = (NV_ENC_VUI_MATRIX_COEFFS)mc;
	}
	u->bitstreamRestrictionFlag = 1;

	memset(&r->ip, 0, sizeof(r->ip));
	r->ip.version = NV_ENC_INITIALIZE_PARAMS_VER;
	r->ip.encodeGUID = NV_ENC_CODEC_H264_GUID;
	r->ip.presetGUID = preset;
	r->ip.tuningInfo = NV_ENC_TUNING_INFO_ULTRA_LOW_LATENCY;
	r->ip.encodeWidth = (uint32_t)r->tw;
	r->ip.encodeHeight = (uint32_t)r->th;
	r->ip.darWidth = (uint32_t)r->tw;
	r->ip.darHeight = (uint32_t)r->th;
	r->ip.maxEncodeWidth = (uint32_t)r->tw;
	r->ip.maxEncodeHeight = (uint32_t)r->th;
	r->ip.frameRateNum = (uint32_t)r->qps;
	r->ip.frameRateDen = 1;
	r->ip.enablePTD = 1;
	r->ip.encodeConfig = &r->cfg;
	st = r->nv.nvEncInitializeEncoder(r->enc, &r->ip);
	if(st != NV_ENC_SUCCESS) { registrar_log("[recod] nvEncInitializeEncoder %d", st); recod_falhou(r, "nvenc-iniciar"); return false; }

	NV_ENC_CREATE_BITSTREAM_BUFFER cb;
	memset(&cb, 0, sizeof(cb));
	cb.version = NV_ENC_CREATE_BITSTREAM_BUFFER_VER;
	st = r->nv.nvEncCreateBitstreamBuffer(r->enc, &cb);
	if(st != NV_ENC_SUCCESS) { registrar_log("[recod] nvEncCreateBitstreamBuffer %d", st); recod_falhou(r, "nvenc-saida"); return false; }
	r->bs = cb.bitstreamBuffer;

	NV_ENC_REGISTER_RESOURCE rr;
	memset(&rr, 0, sizeof(rr));
	rr.version = NV_ENC_REGISTER_RESOURCE_VER;
	rr.resourceType = NV_ENC_INPUT_RESOURCE_TYPE_CUDADEVICEPTR;
	rr.width = (uint32_t)r->tw;
	rr.height = (uint32_t)r->th;
	rr.pitch = (uint32_t)r->pitch;
	rr.resourceToRegister = (void *)(uintptr_t)r->buf;
	rr.bufferFormat = NV_ENC_BUFFER_FORMAT_NV12;
	rr.bufferUsage = NV_ENC_INPUT_IMAGE;
	st = r->nv.nvEncRegisterResource(r->enc, &rr);
	if(st != NV_ENC_SUCCESS) { registrar_log("[recod] nvEncRegisterResource %d", st); recod_falhou(r, "nvenc-registro"); return false; }
	r->reg = rr.registeredResource;

	uint8_t sps[512];
	uint32_t spsTam = 0;
	NV_ENC_SEQUENCE_PARAM_PAYLOAD sp;
	memset(&sp, 0, sizeof(sp));
	sp.version = NV_ENC_SEQUENCE_PARAM_PAYLOAD_VER;
	sp.inBufferSize = sizeof(sps);
	sp.spsppsBuffer = sps;
	sp.outSPSPPSPayloadSize = &spsTam;
	if(r->nv.nvEncGetSequenceParams(r->enc, &sp) == NV_ENC_SUCCESS && spsTam)
	{
		EnterCriticalSection(&travaEnvio);
		free(recodCab);
		recodCab = malloc(spsTam);
		if(recodCab) { memcpy(recodCab, sps, spsTam); recodCabTam = spsTam; }
		LeaveCriticalSection(&travaEnvio);
		recod_saida(5, false, sps, spsTam);
	}
	char json[256];
	int ow = r->fmt.display_area.right - r->fmt.display_area.left, oh = r->fmt.display_area.bottom - r->fmt.display_area.top;
	snprintf(json, sizeof(json), "{\"tipo\":\"recod\",\"largura\":%d,\"altura\":%d,\"kbps\":%d,\"qps\":%d,\"origem\":\"%dx%d\"}",
		r->tw, r->th, r->kbps, r->qps, ow, oh);
	EnterCriticalSection(&travaEnvio);
	snprintf(recodJson, sizeof(recodJson), "%s", json);
	LeaveCriticalSection(&travaEnvio);
	recod_texto(json);
	registrar_log("[recod] codificador %dx%d a %d kbps (PS5 %dx%d)", r->tw, r->th, r->kbps, ow, oh);
	InterlockedExchange(&recodIdr, 1);
	return true;
}

static void recod_mudar_banda(Recod *r, int kbps)
{
	if(!r->enc || kbps == r->kbps) return;
	r->kbps = kbps;
	r->cfg.rcParams.averageBitRate = (uint32_t)kbps * 1000u;
	r->cfg.rcParams.maxBitRate = r->cfg.rcParams.averageBitRate;
	r->cfg.rcParams.vbvBufferSize = r->cfg.rcParams.averageBitRate / (uint32_t)r->qps * 2u;
	r->cfg.rcParams.vbvInitialDelay = r->cfg.rcParams.vbvBufferSize;
	NV_ENC_RECONFIGURE_PARAMS rp;
	memset(&rp, 0, sizeof(rp));
	rp.version = NV_ENC_RECONFIGURE_PARAMS_VER;
	rp.reInitEncodeParams = r->ip;
	rp.reInitEncodeParams.encodeConfig = &r->cfg;
	NVENCSTATUS s = r->nv.nvEncReconfigureEncoder(r->enc, &rp);
	if(s != NV_ENC_SUCCESS) registrar_log("[recod] banda %d kbps falhou (%d)", kbps, s);
}

// o decodificador no tamanho de saída (o NVDEC reduz de graça ao decodificar)
static int recod_abrir_decodificador(Recod *r)
{
	int w, h;
	recod_tamanho(r, &w, &h);
	if(r->dec) { r->cv->cuvidDestroyDecoder(r->dec); r->dec = NULL; }
	CUVIDDECODECREATEINFO d;
	memset(&d, 0, sizeof(d));
	d.CodecType = r->fmt.codec;
	d.ChromaFormat = r->fmt.chroma_format;
	d.OutputFormat = cudaVideoSurfaceFormat_NV12;
	d.bitDepthMinus8 = r->fmt.bit_depth_luma_minus8;
	d.DeinterlaceMode = cudaVideoDeinterlaceMode_Weave;
	d.ulWidth = r->fmt.coded_width;
	d.ulHeight = r->fmt.coded_height;
	d.ulMaxWidth = r->fmt.coded_width;
	d.ulMaxHeight = r->fmt.coded_height;
	d.display_area.left = (short)r->fmt.display_area.left;
	d.display_area.top = (short)r->fmt.display_area.top;
	d.display_area.right = (short)r->fmt.display_area.right;
	d.display_area.bottom = (short)r->fmt.display_area.bottom;
	d.ulTargetWidth = (tcu_ulong)w;
	d.ulTargetHeight = (tcu_ulong)h;
	int sup = r->fmt.min_num_decode_surfaces > 0 ? r->fmt.min_num_decode_surfaces : 8;
	d.ulNumDecodeSurfaces = (tcu_ulong)(sup + 2);
	d.ulNumOutputSurfaces = 2;
	d.ulCreationFlags = cudaVideoCreate_PreferCUVID;
	d.vidLock = r->trava;
	CUresult cr = r->cv->cuvidCreateDecoder(&r->dec, &d);
	if(cr != CUDA_SUCCESS) { registrar_log("[recod] cuvidCreateDecoder %d", (int)cr); r->dec = NULL; recod_falhou(r, "nvdec"); return 0; }
	bool mudou = w != r->tw || h != r->th || !r->enc;
	r->tw = w;
	r->th = h;
	if(mudou && !recod_abrir_codificador(r)) return 0;
	return sup + 2;
}

static int CUDAAPI recod_sequencia(void *u, CUVIDEOFORMAT *f)
{
	Recod *r = (Recod *)u;
	if(r->erro) return 0;
	if(f->bit_depth_luma_minus8) { recod_falhou(r, "10-bits"); return 0; }
	bool igual = r->dec && f->coded_width == r->fmt.coded_width && f->coded_height == r->fmt.coded_height && f->codec == r->fmt.codec;
	r->fmt = *f;
	if(igual) return r->fmt.min_num_decode_surfaces + 2;
	return recod_abrir_decodificador(r);
}

static int CUDAAPI recod_decodificar(void *u, CUVIDPICPARAMS *p)
{
	Recod *r = (Recod *)u;
	if(r->erro || !r->dec) return 0;
	CUresult cr = r->cv->cuvidDecodePicture(r->dec, p);
	if(cr != CUDA_SUCCESS) registrar_log("[recod] cuvidDecodePicture %d", (int)cr);
	return 1;
}

static void recod_codificar(Recod *r)
{
	bool idr = InterlockedExchange(&recodIdr, 0) != 0;
	NV_ENC_MAP_INPUT_RESOURCE map;
	memset(&map, 0, sizeof(map));
	map.version = NV_ENC_MAP_INPUT_RESOURCE_VER;
	map.registeredResource = r->reg;
	NVENCSTATUS s = r->nv.nvEncMapInputResource(r->enc, &map);
	if(s != NV_ENC_SUCCESS) { registrar_log("[recod] nvEncMapInputResource %d", s); return; }
	NV_ENC_PIC_PARAMS pp;
	memset(&pp, 0, sizeof(pp));
	pp.version = NV_ENC_PIC_PARAMS_VER;
	pp.inputBuffer = map.mappedResource;
	pp.bufferFmt = map.mappedBufferFmt;
	pp.inputWidth = (uint32_t)r->tw;
	pp.inputHeight = (uint32_t)r->th;
	pp.inputPitch = (uint32_t)r->pitch;
	pp.outputBitstream = r->bs;
	pp.pictureStruct = NV_ENC_PIC_STRUCT_FRAME;
	pp.inputTimeStamp = (uint64_t)r->quadros;
	if(idr) pp.encodePicFlags = NV_ENC_PIC_FLAG_FORCEIDR | NV_ENC_PIC_FLAG_OUTPUT_SPSPPS;
	double t0 = recod_agora();
	s = r->nv.nvEncEncodePicture(r->enc, &pp);
	if(s == NV_ENC_SUCCESS)
	{
		NV_ENC_LOCK_BITSTREAM lb;
		memset(&lb, 0, sizeof(lb));
		lb.version = NV_ENC_LOCK_BITSTREAM_VER;
		lb.outputBitstream = r->bs;
		s = r->nv.nvEncLockBitstream(r->enc, &lb);
		if(s == NV_ENC_SUCCESS)
		{
			double fim = recod_agora();
			bool chave = lb.pictureType == NV_ENC_PIC_TYPE_IDR;
			recod_saida(4, chave, lb.bitstreamBufferPtr, lb.bitstreamSizeInBytes);
			r->nv.nvEncUnlockBitstream(r->enc, r->bs);
			double ms = fim - r->chegouAtual, cod = fim - t0;
			r->quadros++;
			if(chave) r->chaves++;
			r->somaMs += ms;
			r->somaCod += cod;
			if(ms > r->maxMs) r->maxMs = ms;
			if(cod > r->maxCod) r->maxCod = cod;
		}
		else registrar_log("[recod] nvEncLockBitstream %d", s);
	}
	else registrar_log("[recod] nvEncEncodePicture %d", s);
	r->nv.nvEncUnmapInputResource(r->enc, map.mappedResource);
}

static int CUDAAPI recod_mostrar(void *u, CUVIDPARSERDISPINFO *di)
{
	Recod *r = (Recod *)u;
	if(r->erro || !r->dec || !r->enc || !di) return 1;
	CUVIDPROCPARAMS pp;
	memset(&pp, 0, sizeof(pp));
	pp.progressive_frame = di->progressive_frame;
	pp.top_field_first = di->top_field_first;
	CUdeviceptr src = 0;
	unsigned int pitch = 0;
	CUresult cr = r->cv->cuvidMapVideoFrame(r->dec, di->picture_index, &src, &pitch, &pp);
	if(cr != CUDA_SUCCESS) { registrar_log("[recod] cuvidMapVideoFrame %d", (int)cr); return 1; }
	// NV12: o Y (th linhas) e depois o UV (th/2 linhas), no buffer registrado no NVENC
	CUDA_MEMCPY2D m;
	memset(&m, 0, sizeof(m));
	m.srcMemoryType = CU_MEMORYTYPE_DEVICE;
	m.srcDevice = src;
	m.srcPitch = pitch;
	m.dstMemoryType = CU_MEMORYTYPE_DEVICE;
	m.dstDevice = r->buf;
	m.dstPitch = r->pitch;
	m.WidthInBytes = (size_t)r->tw;
	m.Height = (size_t)r->th;
	bool ok = r->cu->cuMemcpy2D(&m) == CUDA_SUCCESS;
	m.srcDevice = src + (CUdeviceptr)pitch * (CUdeviceptr)r->th;
	m.dstDevice = r->buf + (CUdeviceptr)r->pitch * (CUdeviceptr)r->th;
	m.Height = (size_t)r->th / 2;
	ok = ok && r->cu->cuMemcpy2D(&m) == CUDA_SUCCESS;
	r->cv->cuvidUnmapVideoFrame(r->dec, src);
	if(!ok) { registrar_log("[recod] copia falhou"); return 1; }
	recod_codificar(r);
	return 1;
}

// o tamanho pedido mudou: o decodificador passa a reduzir para o novo (sem esperar quadro-chave do PS5)
// e o codificador abre de novo nesse tamanho (o primeiro quadro dele já é chave)
static void recod_trocar_tamanho(Recod *r)
{
	int w, h;
	recod_tamanho(r, &w, &h);
	if(!r->dec || (w == r->tw && h == r->th)) return;
	CUVIDRECONFIGUREDECODERINFO rc;
	memset(&rc, 0, sizeof(rc));
	rc.ulWidth = r->fmt.coded_width;
	rc.ulHeight = r->fmt.coded_height;
	rc.ulTargetWidth = (unsigned)w;
	rc.ulTargetHeight = (unsigned)h;
	rc.ulNumDecodeSurfaces = (unsigned)(r->fmt.min_num_decode_surfaces > 0 ? r->fmt.min_num_decode_surfaces + 2 : 10);
	rc.display_area.left = (short)r->fmt.display_area.left;
	rc.display_area.top = (short)r->fmt.display_area.top;
	rc.display_area.right = (short)r->fmt.display_area.right;
	rc.display_area.bottom = (short)r->fmt.display_area.bottom;
	CUresult cr = r->cv->cuvidReconfigureDecoder(r->dec, &rc);
	if(cr != CUDA_SUCCESS)
	{
		// sem a troca na hora: decodificador novo, que precisa de um quadro-chave do PS5
		registrar_log("[recod] cuvidReconfigureDecoder %d: decodificador novo", (int)cr);
		if(!recod_abrir_decodificador(r)) return;
		r->esperaChave = true;
		EnterCriticalSection(&travaSessao);
		if(sessao) chiaki_session_request_idr(sessao);
		LeaveCriticalSection(&travaSessao);
		return;
	}
	r->tw = w;
	r->th = h;
	recod_abrir_codificador(r);
}

// um quadro do PS5 que começa uma imagem inteira (H.264: IDR; H.265: IRAP)
static bool recod_eh_chave(const uint8_t *b, size_t n, bool h265)
{
	for(size_t i = 0; i + 3 < n; i++)
	{
		if(b[i] || b[i + 1] || b[i + 2] != 1) continue;
		if(h265) { int t = (b[i + 3] >> 1) & 0x3f; if(t >= 16 && t <= 21) return true; }
		else if((b[i + 3] & 0x1f) == 5) return true;
	}
	return false;
}

static unsigned __stdcall recod_thread(void *arg)
{
	(void)arg;
	Recod rr;
	Recod *r = &rr;
	memset(r, 0, sizeof(*r));
	r->alturaPedida = (int)recodAltura;
	r->kbps = (int)recodKbps;
	r->qps = recodQps > 0 ? (int)recodQps : 60;
	bool h265 = recodH265 != 0;
	if(cuda_load_functions(&r->cu, NULL) < 0) recod_falhou(r, "sem-cuda");
	else if(cuvid_load_functions(&r->cv, NULL) < 0) recod_falhou(r, "sem-nvdec");
	else
	{
		HMODULE dll = LoadLibraryA("nvEncodeAPI64.dll");
		typedef NVENCSTATUS (NVENCAPI *Criar)(NV_ENCODE_API_FUNCTION_LIST *);
		Criar criar = dll ? (Criar)(void *)GetProcAddress(dll, "NvEncodeAPICreateInstance") : NULL;
		r->nv.version = NV_ENCODE_API_FUNCTION_LIST_VER;
		if(!criar || criar(&r->nv) != NV_ENC_SUCCESS) recod_falhou(r, "sem-nvenc");
	}
	CUdevice dev = 0;
	if(!r->erro && (r->cu->cuInit(0) != CUDA_SUCCESS || r->cu->cuDeviceGet(&dev, 0) != CUDA_SUCCESS || r->cu->cuCtxCreate(&r->ctx, 0, dev) != CUDA_SUCCESS)) recod_falhou(r, "cuda");
	if(!r->erro)
	{
		CUcontext solto;
		r->cu->cuCtxPopCurrent(&solto);
		if(r->cv->cuvidCtxLockCreate(&r->trava, r->ctx) != CUDA_SUCCESS) recod_falhou(r, "cuda-trava");
	}
	if(!r->erro)
	{
		CUVIDPARSERPARAMS pp;
		memset(&pp, 0, sizeof(pp));
		pp.CodecType = h265 ? cudaVideoCodec_HEVC : cudaVideoCodec_H264;
		pp.ulMaxNumDecodeSurfaces = 1;     // a sequência diz quantas
		pp.ulMaxDisplayDelay = 0;          // cada quadro sai assim que decodifica (o PS5 não manda quadros B)
		pp.ulErrorThreshold = 100;         // quadro com perda vai assim mesmo (como no decodificador do Chrome)
		pp.pUserData = r;
		pp.pfnSequenceCallback = recod_sequencia;
		pp.pfnDecodePicture = recod_decodificar;
		pp.pfnDisplayPicture = recod_mostrar;
		if(r->cv->cuvidCreateVideoParser(&r->parser, &pp) != CUDA_SUCCESS) recod_falhou(r, "nvdec-parser");
	}
	registrar_log("[recod] ligado (%s, %d p, %d kbps)%s", h265 ? "H.265" : "H.264", r->alturaPedida, r->kbps, r->erro ? ": falhou" : "");
	if(!r->erro && !recodArquivo)
	{
		// o cabeçalho da sessão (VPS/SPS/PPS) só vem no começo dela: o parser recebe a cópia guardada
		EnterCriticalSection(&travaEnvio);
		uint8_t *cab = NULL;
		size_t n = cabecalhoTam;
		if(cabecalho && n) { cab = malloc(n); if(cab) memcpy(cab, cabecalho, n); }
		LeaveCriticalSection(&travaEnvio);
		if(cab)
		{
			r->cu->cuCtxPushCurrent(r->ctx);
			CUVIDSOURCEDATAPACKET pk;
			memset(&pk, 0, sizeof(pk));
			pk.payload = cab;
			pk.payload_size = (tcu_ulong)n;
			r->cv->cuvidParseVideoData(r->parser, &pk);
			CUcontext solto;
			r->cu->cuCtxPopCurrent(&solto);
			free(cab);
		}
	}
	if(!r->erro)
	{
		// começa num quadro-chave do PS5 (o que está na fila pode depender de quadros que já passaram)
		r->esperaChave = true;
		EnterCriticalSection(&travaSessao);
		if(sessao) chiaki_session_request_idr(sessao);
		LeaveCriticalSection(&travaSessao);
	}
	double ultimoLog = recod_agora();
	while(recodLigado && !r->erro)
	{
		WaitForSingleObject(recodAcordar, 100);
		r->cu->cuCtxPushCurrent(r->ctx);
		// pedidos da página
		int alt = (int)recodAltura;
		if(alt != r->alturaPedida) { r->alturaPedida = alt; recod_trocar_tamanho(r); }
		int kb = (int)recodKbps;
		if(kb != r->kbps && r->enc) recod_mudar_banda(r, kb);
		else if(!r->enc) r->kbps = kb;
		for(;;)
		{
			EnterCriticalSection(&travaRecod);
			RecodQuadro *q = recodIni;
			bool estourou = recodNaFila >= RECOD_FILA;
			if(q) { recodIni = q->prox; if(!recodIni) recodFim = NULL; recodNaFila--; }
			LeaveCriticalSection(&travaRecod);
			if(!q || r->erro) { if(q) { free(q->dados); free(q); } break; }
			if(estourou && !r->esperaChave)
			{
				// a placa não deu conta (o jogo dela?): recomeça no próximo quadro-chave do PS5
				registrar_log("[recod] fila cheia: esperando um quadro-chave");
				r->esperaChave = true;
				EnterCriticalSection(&travaSessao);
				if(sessao) chiaki_session_request_idr(sessao);
				LeaveCriticalSection(&travaSessao);
			}
			if(r->esperaChave)
			{
				if(recod_eh_chave(q->dados, q->tam, h265)) r->esperaChave = false;
				else if(r->dec) { r->ignorados++; free(q->dados); free(q); continue; }
			}
			r->chegouAtual = q->chegou;
			CUVIDSOURCEDATAPACKET pk;
			memset(&pk, 0, sizeof(pk));
			pk.payload = q->dados;
			pk.payload_size = (tcu_ulong)q->tam;
			pk.flags = CUVID_PKT_ENDOFPICTURE; // um quadro inteiro por pacote: sai sem esperar o próximo
			CUresult cr = r->cv->cuvidParseVideoData(r->parser, &pk);
			if(cr != CUDA_SUCCESS) registrar_log("[recod] cuvidParseVideoData %d", (int)cr);
			free(q->dados);
			free(q);
		}
		CUcontext solto;
		r->cu->cuCtxPopCurrent(&solto);
		double agora = recod_agora();
		if(agora - ultimoLog >= 10000 && (r->quadros || r->ignorados))
		{
			registrar_log("[recod] 10 s: %d quadros (%d chaves, %d ignorados), %dx%d a %d kbps, chegada->saida %.1f ms (max %.1f), codificar %.1f ms (max %.1f)",
				r->quadros, r->chaves, r->ignorados, r->tw, r->th, r->kbps, r->quadros ? r->somaMs / r->quadros : 0, r->maxMs,
				r->quadros ? r->somaCod / r->quadros : 0, r->maxCod);
			char json[256];
			snprintf(json, sizeof(json), "{\"tipo\":\"recod-conta\",\"quadros\":%d,\"ignorados\":%d,\"ms\":%.1f,\"maxMs\":%.1f,\"codMs\":%.1f}",
				r->quadros, r->ignorados, r->quadros ? r->somaMs / r->quadros : 0, r->maxMs, r->quadros ? r->somaCod / r->quadros : 0);
			recod_texto(json);
			r->quadros = r->chaves = r->ignorados = 0;
			r->somaMs = r->maxMs = r->somaCod = r->maxCod = 0;
			ultimoLog = agora;
		}
	}
	if(r->ctx) r->cu->cuCtxPushCurrent(r->ctx);
	if(r->parser) r->cv->cuvidDestroyVideoParser(r->parser);
	if(r->dec) r->cv->cuvidDestroyDecoder(r->dec);
	if(r->cu) recod_fechar_codificador(r);
	if(r->trava) r->cv->cuvidCtxLockDestroy(r->trava);
	if(r->ctx) { CUcontext solto; r->cu->cuCtxPopCurrent(&solto); r->cu->cuCtxDestroy(r->ctx); }
	if(r->cv) cuvid_free_functions(&r->cv);
	if(r->cu) cuda_free_functions(&r->cu);
	recod_limpar_fila();
	EnterCriticalSection(&travaEnvio);
	recodJson[0] = 0;
	free(recodCab);
	recodCab = NULL;
	recodCabTam = 0;
	LeaveCriticalSection(&travaEnvio);
	if(r->erro)
	{
		char json[160];
		snprintf(json, sizeof(json), "{\"tipo\":\"recod-saiu\",\"erro\":\"%s\"}", r->motivo);
		recod_texto(json);
	}
	registrar_log("[recod] desligado");
	InterlockedExchange(&recodLigado, 0);
	return 0;
}

static void recod_iniciar_travas(void)
{
	InitializeCriticalSection(&travaRecod);
	recodAcordar = CreateEventA(NULL, FALSE, FALSE, NULL);
}

static void recod_parar(void)
{
	InterlockedExchange(&recodLigado, 0);
	SetEvent(recodAcordar);
	if(recodLinha)
	{
		WaitForSingleObject(recodLinha, 5000);
		CloseHandle(recodLinha);
		recodLinha = NULL;
	}
	recod_limpar_fila();
}

// recod {altura, kbps}: liga (ou só muda o tamanho e a banda, se já estiver ligado)
static void recod_pedido(const char *m)
{
	int alt = (int)json_num(m, "altura", recodAltura);
	int kb = (int)json_num(m, "kbps", recodKbps);
	if(alt >= 240 && alt <= 2160) InterlockedExchange(&recodAltura, alt);
	if(kb >= RECOD_MIN_KBPS && kb <= RECOD_MAX_KBPS) InterlockedExchange(&recodKbps, kb);
	if(recodLigado) { SetEvent(recodAcordar); return; }
	EnterCriticalSection(&travaSessao);
	bool temSessao = sessao != NULL;
	if(sessao)
	{
		InterlockedExchange(&recodH265, chiaki_codec_is_h265(sessao->connect_info.video_profile.codec) ? 1 : 0);
		InterlockedExchange(&recodQps, (LONG)sessao->connect_info.video_profile.max_fps);
	}
	LeaveCriticalSection(&travaSessao);
	if(!temSessao) { recod_texto("{\"tipo\":\"recod-saiu\",\"erro\":\"sem-sessao\"}"); return; }
	if(recodLinha) { WaitForSingleObject(recodLinha, 5000); CloseHandle(recodLinha); recodLinha = NULL; }
	recod_limpar_fila();
	seqRecod = 0;
	InterlockedExchange(&recodLigado, 1);
	recodLinha = (HANDLE)_beginthreadex(NULL, 0, recod_thread, NULL, 0, NULL);
	if(!recodLinha) { InterlockedExchange(&recodLigado, 0); recod_texto("{\"tipo\":\"recod-saiu\",\"erro\":\"linha\"}"); }
}

// a página recarregou com a recodificação no ar: o que ela precisa para continuar
static void recod_para_pagina_nova(void)
{
	EnterCriticalSection(&travaEnvio);
	char json[256];
	snprintf(json, sizeof(json), "%s", recodJson);
	uint8_t *cab = NULL;
	size_t n = recodCabTam;
	if(recodCab && n) { cab = malloc(n); if(cab) memcpy(cab, recodCab, n); }
	LeaveCriticalSection(&travaEnvio);
	if(json[0]) enviar_texto(json);
	if(cab) { enviar_binario(5, 0, 0, 0, cab, n); free(cab); }
	InterlockedExchange(&recodIdr, 1);
}

// --teste-recod <arquivo Annex B> <h264|h265> <altura> <kbps> <saida.h264>: a mesma linha, lendo de um
// arquivo no ritmo de 60 qps (sem PS5 e sem página). Mede a chegada->saída de cada quadro no log.
// trocar > 0: no quadro 300 o tamanho vira esse e a banda cai à metade (a troca no meio, como a página faz)
static int recod_teste(const char *entrada, const char *codec, int altura, int kbps, const char *saida, int trocar)
{
	FILE *f = fopen(entrada, "rb");
	if(!f) { fprintf(stderr, "sem %s\n", entrada); return 1; }
	fseek(f, 0, SEEK_END);
	long n = ftell(f);
	fseek(f, 0, SEEK_SET);
	uint8_t *tudo = malloc((size_t)n);
	if(!tudo || fread(tudo, 1, (size_t)n, f) != (size_t)n) { fclose(f); return 1; }
	fclose(f);
	recodArquivo = fopen(saida, "wb");
	if(!recodArquivo) return 1;
	bool h265 = strcmp(codec, "h265") == 0;
	InterlockedExchange(&recodH265, h265);
	InterlockedExchange(&recodAltura, altura);
	InterlockedExchange(&recodKbps, kbps);
	InterlockedExchange(&recodQps, 60);
	InterlockedExchange(&recodLigado, 1);
	recodLinha = (HANDLE)_beginthreadex(NULL, 0, recod_thread, NULL, 0, NULL);
	// separa em quadros: um quadro começa em cada fatia que é a primeira da imagem (first_slice/first_mb = 0),
	// com os VPS/SPS/PPS/SEI de antes dela junto
	long ini = 0, quadros = 0;
	bool temFatia = false;
	for(long i = 0; i + 4 < n; i++)
	{
		if(tudo[i] || tudo[i + 1] || tudo[i + 2] != 1) continue;
		uint8_t b = tudo[i + 3];
		bool fatia, primeira, parametro;
		if(h265) { int t = (b >> 1) & 0x3f; fatia = t < 32; parametro = t >= 32 && t <= 40; primeira = fatia && i + 5 < n && (tudo[i + 5] & 0x80); }
		else { int t = b & 0x1f; fatia = t == 1 || t == 5; parametro = t >= 6 && t <= 9; primeira = fatia && i + 4 < n && (tudo[i + 4] & 0x80); }
		long comeco = i > 0 && tudo[i - 1] == 0 ? i - 1 : i;
		if((primeira || (parametro && temFatia)) && temFatia)
		{
			recod_entregar(tudo + ini, (size_t)(comeco - ini));
			quadros++;
			ini = comeco;
			temFatia = false;
			if(trocar > 0 && quadros == 300)
			{
				InterlockedExchange(&recodAltura, trocar);
				InterlockedExchange(&recodKbps, kbps / 2);
				SetEvent(recodAcordar);
			}
			Sleep(16);
		}
		if(fatia) temFatia = true;
	}
	recod_entregar(tudo + ini, (size_t)(n - ini));
	quadros++;
	Sleep(1500);
	recod_parar();
	fclose(recodArquivo);
	recodArquivo = NULL;
	free(tudo);
	printf("%ld quadros entregues\n", quadros);
	return 0;
}
