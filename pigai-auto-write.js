// ==UserScript==
// @name         批改网 AI 写作助手
// @namespace    http://tampermonkey.net/
// @version      1.0
// @description  批改网作文 AI 辅助脚本，支持复制题目、生成作文、润色改写、填入作文框和可选自动提交
// @author       You
// @match        https://www.pigai.org/*
// @match        https://pigai.org/*
// @match        http://www.pigai.org/*
// @match        http://pigai.org/*
// @grant        GM_xmlhttpRequest
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_addStyle
// ==/UserScript==

(function() {
    'use strict';

    const DEFAULT_CONFIG = {
        apiUrl: 'https://api.openai.com/v1/chat/completions',
        apiToken: '',
        model: 'gpt-4o',
        customBody: '{}',
        targetWords: 180,
        writingLevel: 'senior_high',
        writingStyle: '自然、清晰、符合学生作文水平',
        naturalWriting: true,
        showLog: true
    };

    const LEVEL_PROFILES = {
        primary: {
            label: '小学',
            words: 80,
            prompt: '小学高年级学生水平：句子短而清楚，词汇简单，使用常见时态，结构为简单三段式。'
        },
        junior_high: {
            label: '初中',
            words: 120,
            prompt: '初中学生水平：使用基础复合句和常见连接词，表达完整但不过度复杂，避免大学化词汇。'
        },
        senior_high: {
            label: '高中',
            words: 180,
            prompt: '高中学生水平：结构清楚，能使用适量复合句、过渡词和例子，语言自然但不过度华丽。'
        },
        cet4: {
            label: '大学四级',
            words: 180,
            prompt: '大学四级水平：观点明确，段落连贯，词汇和句式略丰富，但保持清晰直接。'
        },
        cet6: {
            label: '大学六级',
            words: 220,
            prompt: '大学六级水平：论证更充分，词汇较丰富，句式更多样，保持自然流畅。'
        },
        postgraduate: {
            label: '考研',
            words: 220,
            prompt: '考研英语水平：结构严谨，论证有层次，表达正式但不过度堆砌高级词。'
        },
        adult: {
            label: '成人/通用',
            words: 160,
            prompt: '通用英语写作水平：表达自然清楚，内容切题，难度适中。'
        }
    };

    const state = {
        currentResult: '',
        currentMode: '',
        isRunning: false
    };

    const TOPIC_SELECTORS = [
        'h1',
        'h2',
        '.title',
        '.topic',
        '.requirement',
        '.requirements',
        '.content',
        '.writing-title',
        '.essay-title',
        '.essay-topic',
        '.pigai-title',
        '.pigai-topic',
        '[class*="title"]',
        '[class*="topic"]',
        '[class*="require"]',
        '[class*="content"]'
    ];

    function getConfig() {
        return {
            apiUrl: GM_getValue('pigai_apiUrl', DEFAULT_CONFIG.apiUrl),
            apiToken: GM_getValue('pigai_apiToken', DEFAULT_CONFIG.apiToken),
            model: GM_getValue('pigai_model', DEFAULT_CONFIG.model),
            customBody: GM_getValue('pigai_customBody', DEFAULT_CONFIG.customBody),
            targetWords: GM_getValue('pigai_targetWords', DEFAULT_CONFIG.targetWords),
            writingLevel: GM_getValue('pigai_writingLevel', DEFAULT_CONFIG.writingLevel),
            writingStyle: GM_getValue('pigai_writingStyle', DEFAULT_CONFIG.writingStyle),
            naturalWriting: GM_getValue('pigai_naturalWriting', DEFAULT_CONFIG.naturalWriting),
            showLog: GM_getValue('pigai_showLog', DEFAULT_CONFIG.showLog)
        };
    }

    function saveConfig(newConfig) {
        for (const key in newConfig) {
            GM_setValue('pigai_' + key, newConfig[key]);
        }
        showStatus('配置已保存');
        log('配置已保存');
    }

    function sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    function isScriptElement(el) {
        return el.closest && (el.closest('#pigai-ai-panel') || el.closest('#pigai-min-icon'));
    }

    function cleanText(text) {
        return (text || '')
            .replace(/\s+/g, ' ')
            .replace(/批改网 AI 写作助手.*$/g, '')
            .trim();
    }

    function isUsefulTopicText(text) {
        if (!text || text.length < 8 || text.length > 4000) return false;
        if (/登录|注册|首页|导航|帮助|客服|消息|退出|设置|常见表达|请在下方写入正文|上传附件|添加备注|保存数据|恢复数据|复制到剪贴板/.test(text) && text.length < 120) return false;
        return /作文|写作|题目|要求|Directions|Write|writing|essay|composition|words?|字|不少于|左右|请|Importance|Developing|Communication|Skills/.test(text) || text.length > 80;
    }

    function extractPigaiHeaderTopic() {
        const bodyText = document.body ? document.body.innerText : '';
        const requirementMatch = bodyText.match(/要求\s+([^\n]+?)(?=\n|作文号|教师|字数|满分|$)/);
        const idMatch = bodyText.match(/作文号[:：]?\s*([\w-]+)/);
        const wordMatch = bodyText.match(/字数[:：]?\s*([0-9]+\s*[~～\-—至到]\s*[0-9]+)/);
        const scoreMatch = bodyText.match(/满分[:：]?\s*([0-9]+)/);

        const parts = [];
        if (requirementMatch) parts.push(`要求：${cleanText(requirementMatch[1])}`);
        if (idMatch) parts.push(`作文号：${idMatch[1]}`);
        if (wordMatch) parts.push(`字数：${wordMatch[1].replace(/\s+/g, '')}`);
        if (scoreMatch) parts.push(`满分：${scoreMatch[1]}`);
        return parts.join('\n');
    }

    function getWordLimitFromPage() {
        const bodyText = document.body ? document.body.innerText : '';
        const match = bodyText.match(/字数[:：]?\s*([0-9]+)\s*[~～\-—至到]\s*([0-9]+)/);
        if (!match) return null;
        return {
            min: parseInt(match[1], 10),
            max: parseInt(match[2], 10),
            text: `${match[1]}~${match[2]}`
        };
    }

    function getEssayContext() {
        const parts = [];
        const seen = new Set();
        const headerTopic = extractPigaiHeaderTopic();
        if (headerTopic) {
            seen.add(headerTopic);
            parts.push(headerTopic);
        }

        for (const selector of TOPIC_SELECTORS) {
            document.querySelectorAll(selector).forEach(el => {
                if (isScriptElement(el)) return;
                if (el.closest('nav, header, footer, button, a, form, #pigai-ai-panel')) return;
                const text = cleanText(el.textContent);
                if (!isUsefulTopicText(text) || seen.has(text)) return;
                seen.add(text);
                parts.push(text);
            });
            if (parts.join('\n').length > 500) break;
        }

        if (parts.length === 0) {
            document.querySelectorAll('p, div, section, article, td, span').forEach(el => {
                if (parts.length >= 8) return;
                if (isScriptElement(el)) return;
                if (el.closest('nav, header, footer, button, a, form, #pigai-ai-panel')) return;
                const rect = el.getBoundingClientRect();
                if (rect.width === 0 || rect.height === 0) return;
                const text = cleanText(el.textContent);
                if (!isUsefulTopicText(text) || seen.has(text)) return;
                seen.add(text);
                parts.push(text);
            });
        }

        return {
            topic: parts.slice(0, 8).join('\n'),
            wordLimit: getWordLimitFromPage(),
            url: location.href,
            title: document.title
        };
    }

    function findEssayTextarea() {
        const textareas = Array.from(document.querySelectorAll('textarea')).filter(el => !isScriptElement(el));
        if (textareas.length > 0) {
            const visible = textareas.filter(el => {
                const rect = el.getBoundingClientRect();
                return rect.width > 120 && rect.height > 60 && !el.disabled && !el.readOnly;
            });
            if (visible.length > 0) {
                return visible.sort((a, b) => (b.offsetWidth * b.offsetHeight) - (a.offsetWidth * a.offsetHeight))[0];
            }
        }

        const editables = Array.from(document.querySelectorAll('[contenteditable="true"]')).filter(el => !isScriptElement(el));
        if (editables.length > 0) {
            const visible = editables.filter(el => {
                const rect = el.getBoundingClientRect();
                return rect.width > 120 && rect.height > 60;
            });
            if (visible.length > 0) return visible[0];
        }

        const inputs = Array.from(document.querySelectorAll('input[type="text"]')).filter(el => !isScriptElement(el));
        return inputs.find(el => {
            const rect = el.getBoundingClientRect();
            return rect.width > 250 && !el.disabled && !el.readOnly;
        }) || null;
    }

    function getCurrentEssayText() {
        const editor = findEssayTextarea();
        if (!editor) return '';
        if ('value' in editor) return editor.value.trim();
        return editor.textContent.trim();
    }

    function fillEssay(text) {
        const editor = findEssayTextarea();
        if (!editor) {
            showStatus('未找到作文输入框');
            log('未找到作文输入框');
            return false;
        }

        editor.focus();
        if ('value' in editor) {
            editor.value = text;
            editor.dispatchEvent(new Event('input', { bubbles: true }));
            editor.dispatchEvent(new Event('change', { bubbles: true }));
        } else {
            editor.textContent = text;
            editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
        }
        showStatus('作文已填入');
        log('作文已填入输入框');
        return true;
    }

    function findButton(keywords) {
        const candidates = document.querySelectorAll('button, input[type="submit"], input[type="button"], a, .btn');
        for (const el of candidates) {
            if (isScriptElement(el)) continue;
            const text = cleanText(el.textContent || el.value || el.getAttribute('title'));
            if (!text) continue;
            for (const keyword of keywords) {
                if (text.toLowerCase().includes(keyword.toLowerCase())) return el;
            }
        }
        return null;
    }

    function submitEssay() {
        const btn = findButton(['提交作文', '提交', '保存', '完成', 'Submit', 'save']);
        if (!btn) {
            showStatus('未找到提交按钮');
            log('未找到提交按钮');
            return false;
        }
        btn.click();
        showStatus('已点击提交按钮');
        log('已点击提交按钮');
        return true;
    }

    async function copyTopic() {
        const context = getEssayContext();
        if (!context.topic) {
            showStatus('未检测到作文题目');
            return;
        }
        await navigator.clipboard.writeText(`【作文题目】\n${context.topic}`);
        showStatus('题目已复制');
        log('作文题目已复制');
    }

    function buildPrompt(mode, context, essayText) {
        const config = getConfigFromInputs();
        const levelProfile = LEVEL_PROFILES[config.writingLevel] || LEVEL_PROFILES.senior_high;
        const wordRequirement = context.wordLimit
            ? `严格控制在 ${context.wordLimit.text} 词范围内，尽量接近中间值。`
            : `目标字数约 ${config.targetWords} 词。`;
        const naturalRequirement = config.naturalWriting
            ? '\n- 写得像真实学生临场完成：允许少量自然但不影响得分的表达朴素感，避免模板腔、AI腔、过度工整的排比和明显套话\n- 不要使用过于高级或罕见的词汇，不要每段都使用相同连接词，不要写得像范文机器生成'
            : '';

        if (mode === 'polish') {
            return `你是英语作文润色助手。请在保持原意和学生写作水平自然可信的前提下，润色下面这篇英文作文。\n\n要求：\n- ${levelProfile.prompt}\n- 修正语法、拼写、搭配和表达问题\n- 提升连贯性和句式多样性\n- 不要过度拔高到明显不像学生写作${naturalRequirement}\n- 只返回润色后的英文作文，不要解释，不要 Markdown\n\n作文题目/要求：\n${context.topic || '(页面未检测到题目)'}\n\n原作文：\n${essayText}`;
        }

        if (mode === 'improve') {
            const feedback = getPigaiFeedbackText();
            return `你是英语作文修改助手。下面是一篇已提交后得到批改网反馈的作文，请根据反馈继续完善。\n\n要求：\n- ${levelProfile.prompt}\n- ${wordRequirement}\n- 优先处理批改反馈中指出的拼写、用词、搭配和表达问题\n- 保持原文主要意思和段落结构，不要重写成完全不同的文章\n- 修改后仍像真实学生作文，不要过度模板化${naturalRequirement}\n- 只返回修改后的英文作文正文，不要解释，不要 Markdown\n\n作文题目/要求：\n${context.topic || '(页面未检测到题目)'}\n\n当前作文：\n${essayText}\n\n批改网反馈：\n${feedback || '(未检测到批改反馈，请主要按题目和原文自然完善)'}`;
        }

        return `你是英语作文写作助手。请根据批改网作文题目写一篇英文作文。\n\n写作要求：\n- ${levelProfile.prompt}\n- ${wordRequirement}\n- 风格：${config.writingStyle}\n- 内容切题，结构完整，有开头、主体和结尾${naturalRequirement}\n- 只返回英文作文正文，不要标题、解释或 Markdown\n\n作文题目/要求：\n${context.topic || context.title || location.href}`;
    }

    function getConfigFromInputs() {
        const config = getConfig();
        return {
            apiUrl: document.getElementById('cfg-url')?.value.trim() || config.apiUrl,
            apiToken: document.getElementById('cfg-token')?.value.trim() || config.apiToken,
            model: document.getElementById('cfg-model')?.value.trim() || config.model,
            customBody: document.getElementById('cfg-custom')?.value || config.customBody,
            targetWords: parseInt(document.getElementById('cfg-words')?.value, 10) || config.targetWords,
            writingLevel: document.getElementById('cfg-level')?.value || config.writingLevel,
            writingStyle: document.getElementById('cfg-style')?.value.trim() || config.writingStyle,
            naturalWriting: document.getElementById('cfg-natural')?.checked ?? config.naturalWriting,
            showLog: document.getElementById('cfg-show-log')?.checked ?? config.showLog
        };
    }

    function callAI(prompt) {
        return new Promise((resolve, reject) => {
            const config = getConfigFromInputs();
            if (!config.apiUrl || !config.apiToken) {
                reject(new Error('请先配置 API URL 和 Token'));
                return;
            }

            let payload = {
                model: config.model,
                messages: [{ role: 'user', content: prompt }],
                stream: false
            };

            if (config.customBody) {
                try {
                    payload = { ...payload, ...JSON.parse(config.customBody) };
                } catch (e) {
                    reject(new Error('自定义参数不是合法 JSON'));
                    return;
                }
            }

            GM_xmlhttpRequest({
                method: 'POST',
                url: config.apiUrl,
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${config.apiToken}`
                },
                data: JSON.stringify(payload),
                onload: response => {
                    if (response.status !== 200) {
                        reject(new Error(`API 请求失败: ${response.status}`));
                        return;
                    }
                    try {
                        const res = JSON.parse(response.responseText);
                        const content = res.choices[0].message.content
                            .replace(/```[\w]*\n?/g, '')
                            .replace(/```/g, '')
                            .trim();
                        resolve(content);
                    } catch (e) {
                        reject(new Error('API 返回解析失败'));
                    }
                },
                onerror: () => reject(new Error('网络请求错误'))
            });
        });
    }

    async function runGenerate() {
        if (state.isRunning) return;
        state.isRunning = true;
        state.currentMode = 'generate';
        showStatus('AI 正在生成作文...');
        try {
            const context = getEssayContext();
            const result = await callAI(buildPrompt('generate', context, ''));
            setResult(result);
            showStatus('作文生成完成');
            log('作文生成完成');
            return result;
        } catch (e) {
            showStatus(e.message);
            log(e.message);
            return '';
        } finally {
            state.isRunning = false;
        }
    }

    async function runPolish() {
        if (state.isRunning) return;
        const essayText = getCurrentEssayText();
        if (!essayText) {
            showStatus('作文框为空，请先输入或生成作文');
            return;
        }
        state.isRunning = true;
        state.currentMode = 'polish';
        showStatus('AI 正在润色作文...');
        try {
            const context = getEssayContext();
            const result = await callAI(buildPrompt('polish', context, essayText));
            setResult(result);
            showStatus('润色完成');
            log('作文润色完成');
            return result;
        } catch (e) {
            showStatus(e.message);
            log(e.message);
            return '';
        } finally {
            state.isRunning = false;
        }
    }

    async function runImprove() {
        if (state.isRunning) return;
        const essayText = getCurrentEssayText() || state.currentResult;
        if (!essayText) {
            showStatus('未找到当前作文，请先生成或在作文框中输入内容');
            return;
        }
        state.isRunning = true;
        state.currentMode = 'improve';
        showStatus('AI 正在根据批改反馈完善...');
        try {
            const context = getEssayContext();
            const result = await callAI(buildPrompt('improve', context, essayText));
            setResult(result);
            showStatus('完善完成，可点击填入结果');
            log('作文完善完成');
            return result;
        } catch (e) {
            showStatus(e.message);
            log(e.message);
            return '';
        } finally {
            state.isRunning = false;
        }
    }

    function getPigaiFeedbackText() {
        const parts = [];
        const seen = new Set();
        document.querySelectorAll('tr, li, p, div, span, td').forEach(el => {
            if (isScriptElement(el)) return;
            if (el.closest('nav, header, footer, button, a, form, #pigai-ai-panel')) return;
            const text = cleanText(el.innerText || el.textContent);
            if (!text || text.length < 8 || text.length > 500 || seen.has(text)) return;
            if (/学习提示|拼写错误|推荐表达|搭配|易混词汇|去提问|修改|详情|均有|意思相近|注意|检查/.test(text)) {
                seen.add(text);
                parts.push(text);
            }
        });
        return parts.slice(0, 30).join('\n');
    }

    function setResult(text) {
        state.currentResult = text;
        const box = document.getElementById('ai-result-box');
        const content = document.getElementById('ai-result-content');
        if (content) content.textContent = text;
        if (box) box.classList.add('visible');
    }

    function fillCurrentResult() {
        if (!state.currentResult) {
            showStatus('暂无 AI 结果');
            return;
        }
        fillEssay(state.currentResult);
    }

    async function copyResult() {
        if (!state.currentResult) {
            showStatus('暂无 AI 结果');
            return;
        }
        await navigator.clipboard.writeText(state.currentResult);
        showStatus('AI 结果已复制');
    }

    function createGUI() {
        GM_addStyle(`
            #pigai-ai-panel {
                position: fixed;
                top: 20px;
                right: 20px;
                width: 350px;
                background: #fff;
                box-shadow: 0 8px 24px rgba(0,0,0,0.16);
                border-radius: 8px;
                z-index: 99999;
                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif;
                font-size: 14px;
                color: #333;
                border: 1px solid #ebeef5;
                overflow: hidden;
            }
            #pigai-ai-header {
                padding: 12px 16px;
                background: linear-gradient(135deg, #18a058, #0f8a45);
                color: white;
                display: flex;
                justify-content: space-between;
                align-items: center;
                cursor: move;
                user-select: none;
            }
            #pigai-ai-header h3 { margin: 0; font-size: 15px; font-weight: 600; }
            .pigai-header-controls button {
                background: rgba(255,255,255,0.2);
                border: none;
                color: white;
                width: 24px;
                height: 24px;
                border-radius: 4px;
                cursor: pointer;
                margin-left: 8px;
            }
            #pigai-ai-content { padding: 16px; max-height: 80vh; overflow-y: auto; }
            .pigai-status-box {
                background: #f5f7fa;
                padding: 10px;
                border-radius: 6px;
                font-size: 12px;
                color: #606266;
                min-height: 20px;
                word-break: break-all;
                line-height: 1.4;
                margin-bottom: 12px;
            }
            .pigai-control-group { display: flex; gap: 8px; margin-bottom: 10px; }
            .pigai-btn {
                flex: 1;
                padding: 8px 12px;
                border: none;
                border-radius: 6px;
                cursor: pointer;
                font-size: 13px;
                font-weight: 500;
                color: white;
            }
            .pigai-btn:hover { filter: brightness(0.95); }
            .pigai-btn-primary { background: #18a058; }
            .pigai-btn-blue { background: #2080f0; }
            .pigai-btn-purple { background: #722ed1; }
            .pigai-btn-warning { background: #f0a020; }
            .pigai-btn-danger { background: #d03050; }
            .pigai-btn-info { background: #909399; }
            .pigai-form-item { margin-bottom: 8px; }
            .pigai-form-label { display: block; font-size: 12px; color: #606266; margin-bottom: 4px; }
            .pigai-form-input {
                width: 100%;
                padding: 6px 8px;
                border: 1px solid #dcdfe6;
                border-radius: 4px;
                font-size: 12px;
                box-sizing: border-box;
            }
            .pigai-collapsible-header {
                cursor: pointer;
                font-weight: 600;
                font-size: 13px;
                padding: 8px 0;
                border-bottom: 1px solid #eee;
                margin-top: 8px;
            }
            .pigai-collapsible-content { display: none; padding-top: 10px; }
            .pigai-collapsible-content.visible { display: block; }
            .pigai-topic-preview {
                padding: 8px;
                margin-bottom: 10px;
                background: #f6ffed;
                border: 1px solid #b7eb8f;
                border-radius: 6px;
                font-size: 12px;
                color: #333;
                line-height: 1.45;
                max-height: 96px;
                overflow-y: auto;
                white-space: pre-wrap;
                word-break: break-word;
            }
            #pigai-log-area {
                margin-top: 10px;
                padding: 8px;
                height: 90px;
                overflow-y: auto;
                background: #f8f9fa;
                border: 1px solid #eee;
                border-radius: 4px;
                font-size: 11px;
                line-height: 1.5;
                white-space: pre-wrap;
                color: #666;
            }
            #pigai-min-icon {
                position: fixed;
                top: 20px;
                right: 20px;
                width: 50px;
                height: 50px;
                background: linear-gradient(135deg, #18a058, #0f8a45);
                border-radius: 50%;
                box-shadow: 0 4px 12px rgba(24,160,88,0.4);
                z-index: 99999;
                display: none;
                align-items: center;
                justify-content: center;
                cursor: pointer;
                color: white;
                font-size: 14px;
                font-weight: bold;
            }
        `);

        const config = getConfig();
        const levelOptions = Object.entries(LEVEL_PROFILES).map(([value, profile]) =>
            `<option value="${value}" ${config.writingLevel === value ? 'selected' : ''}>${profile.label}</option>`
        ).join('');
        const panel = document.createElement('div');
        panel.id = 'pigai-ai-panel';
        panel.innerHTML = `
            <div id="pigai-ai-header">
                <h3>批改网 AI 写作助手</h3>
                <div class="pigai-header-controls">
                    <button id="btn-settings" title="设置">⚙</button>
                    <button id="btn-minimize" title="最小化">−</button>
                </div>
            </div>
            <div id="pigai-ai-content">
                <div id="status-msg" class="pigai-status-box">准备就绪</div>
                <div id="detected-topic" class="pigai-topic-preview">识别题目：等待检测...</div>

                <div class="pigai-form-item">
                    <label class="pigai-form-label">作文级别</label>
                    <select id="cfg-level" class="pigai-form-input">${levelOptions}</select>
                </div>
                <div class="pigai-control-group">
                    <div style="flex: 1;">
                        <label class="pigai-form-label">目标词数</label>
                        <input id="cfg-words" type="number" class="pigai-form-input" value="${config.targetWords}">
                    </div>
                    <div style="flex: 2;">
                        <label class="pigai-form-label">写作风格</label>
                        <input id="cfg-style" class="pigai-form-input" value="${escapeHtml(config.writingStyle)}">
                    </div>
                </div>

                <div class="pigai-control-group">
                    <button id="btn-generate" class="pigai-btn pigai-btn-purple">生成作文</button>
                    <button id="btn-polish" class="pigai-btn pigai-btn-blue">润色改写</button>
                </div>
                <div class="pigai-control-group">
                    <button id="btn-improve" class="pigai-btn pigai-btn-primary">根据批改继续完善</button>
                </div>
                <div class="pigai-control-group">
                    <button id="btn-copy-topic" class="pigai-btn pigai-btn-info">复制题目</button>
                    <button id="btn-fill-result" class="pigai-btn pigai-btn-warning">填入结果</button>
                </div>

                <label style="font-size: 12px; cursor: pointer; display: block; margin-bottom: 8px;">
                    <input type="checkbox" id="cfg-natural" ${config.naturalWriting ? 'checked' : ''}> 自然学生风格（降低 AI 痕迹）
                </label>

                <div id="settings-box" class="pigai-collapsible-content">
                    <div class="pigai-form-item">
                        <label class="pigai-form-label">API URL</label>
                        <input id="cfg-url" class="pigai-form-input" value="${escapeHtml(config.apiUrl)}">
                    </div>
                    <div class="pigai-form-item">
                        <label class="pigai-form-label">API Token</label>
                        <input id="cfg-token" type="password" class="pigai-form-input" value="${escapeHtml(config.apiToken)}">
                    </div>
                    <div class="pigai-form-item">
                        <label class="pigai-form-label">Model</label>
                        <input id="cfg-model" class="pigai-form-input" value="${escapeHtml(config.model)}">
                    </div>
                    <div class="pigai-form-item">
                        <label class="pigai-form-label">自定义参数 JSON</label>
                        <textarea id="cfg-custom" class="pigai-form-input" style="height: 54px; font-family: monospace;">${escapeHtml(config.customBody)}</textarea>
                    </div>
                    <label style="font-size: 12px; cursor: pointer; display: block; margin-bottom: 8px;">
                        <input type="checkbox" id="cfg-show-log" ${config.showLog ? 'checked' : ''}> 显示日志
                    </label>
                    <div class="pigai-control-group">
                        <button id="btn-test-api" class="pigai-btn pigai-btn-blue">测试 API</button>
                        <button id="btn-save-cfg" class="pigai-btn pigai-btn-primary">保存配置</button>
                    </div>
                </div>

                <div class="pigai-collapsible-header" id="ai-result-header">AI 结果（点击展开）</div>
                <div class="pigai-collapsible-content" id="ai-result-box">
                    <div id="ai-result-content" style="padding: 8px; background: #f8f9fa; border-radius: 4px; font-size: 12px; white-space: pre-wrap; word-break: break-word; max-height: 220px; overflow-y: auto; font-family: Georgia, serif; border: 1px solid #eee;">等待 AI 返回结果...</div>
                    <div class="pigai-control-group" style="margin-top: 8px; margin-bottom: 0;">
                        <button id="btn-copy-result" class="pigai-btn pigai-btn-info">复制结果</button>
                        <button id="btn-fill-result-2" class="pigai-btn pigai-btn-warning">填入结果</button>
                    </div>
                </div>

                <div id="pigai-log-area">等待操作...</div>
            </div>
        `;
        document.body.appendChild(panel);

        const minIcon = document.createElement('div');
        minIcon.id = 'pigai-min-icon';
        minIcon.textContent = '批改';
        minIcon.title = '点击恢复面板';
        document.body.appendChild(minIcon);

        bindPanelEvents(panel, minIcon);
        bindActionEvents();
        syncLevelDefaults(false);
        detectAndUpdate();
    }

    function escapeHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function bindPanelEvents(panel, minIcon) {
        const header = document.getElementById('pigai-ai-header');
        let dragging = false;
        let moved = false;
        let justDragged = false;
        let offsetX = 0;
        let offsetY = 0;

        function dragStart(e) {
            if (e.target.tagName === 'BUTTON') return;
            const target = panel.style.display === 'none' ? minIcon : panel;
            const rect = target.getBoundingClientRect();
            offsetX = e.clientX - rect.left;
            offsetY = e.clientY - rect.top;
            dragging = true;
            moved = false;
        }

        function drag(e) {
            if (!dragging) return;
            e.preventDefault();
            moved = true;
            const x = e.clientX - offsetX;
            const y = e.clientY - offsetY;
            panel.style.left = x + 'px';
            panel.style.top = y + 'px';
            panel.style.right = 'auto';
            minIcon.style.left = x + 'px';
            minIcon.style.top = y + 'px';
            minIcon.style.right = 'auto';
            GM_setValue('pigai_panel_left', x);
            GM_setValue('pigai_panel_top', y);
        }

        function dragEnd() {
            if (dragging && moved) {
                justDragged = true;
                setTimeout(() => { justDragged = false; }, 80);
            }
            dragging = false;
        }

        const savedLeft = GM_getValue('pigai_panel_left', null);
        const savedTop = GM_getValue('pigai_panel_top', null);
        if (savedLeft !== null && savedTop !== null) {
            panel.style.left = savedLeft + 'px';
            panel.style.top = savedTop + 'px';
            panel.style.right = 'auto';
            minIcon.style.left = savedLeft + 'px';
            minIcon.style.top = savedTop + 'px';
            minIcon.style.right = 'auto';
        }

        header.addEventListener('mousedown', dragStart);
        minIcon.addEventListener('mousedown', dragStart);
        document.addEventListener('mousemove', drag);
        document.addEventListener('mouseup', dragEnd);

        document.getElementById('btn-minimize').addEventListener('click', () => {
            panel.style.display = 'none';
            minIcon.style.display = 'flex';
        });
        minIcon.addEventListener('click', () => {
            if (justDragged) return;
            panel.style.display = 'block';
            minIcon.style.display = 'none';
        });
        document.getElementById('btn-settings').addEventListener('click', () => {
            document.getElementById('settings-box').classList.toggle('visible');
        });
        document.getElementById('ai-result-header').addEventListener('click', () => {
            document.getElementById('ai-result-box').classList.toggle('visible');
        });
    }

    function bindActionEvents() {
        document.getElementById('btn-copy-topic').addEventListener('click', copyTopic);
        document.getElementById('btn-generate').addEventListener('click', runGenerate);
        document.getElementById('btn-polish').addEventListener('click', runPolish);
        document.getElementById('btn-improve').addEventListener('click', runImprove);
        document.getElementById('btn-fill-result').addEventListener('click', fillCurrentResult);
        document.getElementById('btn-fill-result-2').addEventListener('click', fillCurrentResult);
        document.getElementById('btn-copy-result').addEventListener('click', copyResult);
        document.getElementById('btn-test-api').addEventListener('click', testAPI);
        document.getElementById('cfg-level').addEventListener('change', () => syncLevelDefaults(true));
        document.getElementById('chk-auto-submit').addEventListener('change', e => saveConfig({ autoSubmit: e.target.checked }));
        document.getElementById('btn-save-cfg').addEventListener('click', () => {
            const config = getConfigFromInputs();
            saveConfig({
                apiUrl: config.apiUrl,
                apiToken: config.apiToken,
                model: config.model,
                customBody: config.customBody,
                targetWords: config.targetWords,
                writingLevel: config.writingLevel,
                writingStyle: config.writingStyle,
                naturalWriting: config.naturalWriting,
                showLog: config.showLog
            });
        });
    }

    function syncLevelDefaults(shouldUpdateWords) {
        const level = document.getElementById('cfg-level')?.value;
        const profile = LEVEL_PROFILES[level];
        const wordsInput = document.getElementById('cfg-words');
        if (!profile || !wordsInput) return;
        if (shouldUpdateWords) {
            const pageLimit = getWordLimitFromPage();
            wordsInput.value = pageLimit ? Math.floor((pageLimit.min + pageLimit.max) / 2) : profile.words;
        }
        showStatus(`作文级别：${profile.label}`);
    }

    function testAPI() {
        const config = getConfigFromInputs();
        if (!config.apiUrl || !config.apiToken) {
            showStatus('请先填写 API URL 和 Token');
            return;
        }
        showStatus('正在测试 API...');
        let payload = {
            model: config.model || 'gpt-4o',
            messages: [{ role: 'user', content: 'hi' }],
            max_tokens: 5
        };
        if (config.customBody) {
            try {
                payload = { ...payload, ...JSON.parse(config.customBody) };
            } catch (e) {
                showStatus('自定义参数不是合法 JSON');
                return;
            }
        }
        GM_xmlhttpRequest({
            method: 'POST',
            url: config.apiUrl,
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${config.apiToken}`
            },
            data: JSON.stringify(payload),
            onload: response => {
                if (response.status === 200) {
                    showStatus('API 连接成功');
                    log('API 测试通过');
                } else {
                    showStatus(`API 测试失败: ${response.status}`);
                    log(response.responseText.substring(0, 300));
                }
            },
            onerror: () => showStatus('API 网络请求失败')
        });
    }

    function showStatus(msg) {
        const el = document.getElementById('status-msg');
        if (!el) return;
        el.textContent = msg;
        el.style.background = '#fff8dc';
        setTimeout(() => { el.style.background = '#f5f7fa'; }, 500);
    }

    function log(msg) {
        const config = getConfigFromInputsSafe();
        const area = document.getElementById('pigai-log-area');
        if (area && config.showLog) {
            area.textContent += `\n${new Date().toLocaleTimeString()}: ${msg}`;
            area.scrollTop = area.scrollHeight;
        }
        console.log('[Pigai-AI]', msg);
    }

    function getConfigFromInputsSafe() {
        try {
            return getConfigFromInputs();
        } catch (e) {
            return getConfig();
        }
    }

    function detectAndUpdate() {
        const context = getEssayContext();
        const editor = findEssayTextarea();
        const topicBox = document.getElementById('detected-topic');
        if (topicBox) {
            topicBox.textContent = context.topic ? `识别题目：\n${context.topic}` : '识别题目：未检测到';
        }
        const wordsInput = document.getElementById('cfg-words');
        if (context.wordLimit && wordsInput && !wordsInput.dataset.pageSynced) {
            wordsInput.value = Math.floor((context.wordLimit.min + context.wordLimit.max) / 2);
            wordsInput.dataset.pageSynced = '1';
        }
        if (context.topic && editor) {
            showStatus('检测到作文题目和输入框');
        } else if (context.topic) {
            showStatus('检测到作文题目，未找到输入框');
        } else if (editor) {
            showStatus('检测到输入框，未检测到题目');
        }
    }

    function init() {
        if (document.getElementById('pigai-ai-panel')) return;
        createGUI();
        const observer = new MutationObserver(() => {
            if (!state.isRunning) setTimeout(detectAndUpdate, 300);
        });
        observer.observe(document.body, { childList: true, subtree: true });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => setTimeout(init, 800));
    } else {
        setTimeout(init, 800);
    }
})();
