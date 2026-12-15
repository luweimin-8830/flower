package handler

import (
	"encoding/json"
	"wxcloud-golang/db/model"
	"wxcloud-golang/response"
	"wxcloud-golang/service"

	"time"

	"github.com/gin-gonic/gin"
)

type CreatePlantRequest struct {
	PriceCents json.RawMessage `json:"priceCents"`
	Name       string          `json:"name" binding:"required"`
	FamilyID   uint            `json:"familyId" binding:"required"`
	Tags       []struct {
		ID uint `json:"id"`
	} `json:"tags"`
	CoverID  uint   `json:"coverId"`
	Desc     string `json:"desc"`
	Birthday string `json:"birthday"`
	OpenId   string `json:"openId"`
}

// {
// 	"familyId":1,
// 	"name":"植物2",
// 	"tags":[{"id":1},{"id":2}]
//   }

type UpdatePlantRequest struct {
	PriceCents json.RawMessage `json:"priceCents"`
	ID         uint            `json:"id" binding:"required"`
	Name       string          `json:"name"`
	Desc       string          `json:"desc"`
	CoverID    uint            `json:"coverId"`
	Birthday   string          `json:"birthday"`
	DeathAt    string          `json:"deathAt"`
	Tags       []struct {
		ID uint `json:"id"`
	} `json:"tags"` // 如果不传 nil，传空数组 [] 代表清空标签
}

type GetPlantsRequest struct {
	FamilyID uint   `json:"familyId" binding:"required"`
	Page     int    `json:"page"`
	PageSize int    `json:"pageSize"`
	TagID    uint   `json:"tagId"`
	Keyword  string `json:"keyword"`
}

type plantRequest struct {
	ID uint `json:"id" binding:"required"`
}

func CreatePlantHandler(c *gin.Context) {
	var req CreatePlantRequest
	OPENID := c.GetHeader("X-WX-OPENID")
	if err := c.ShouldBindJSON(&req); err != nil {
		response.FailWithCode(c, 401, "参数错误"+err.Error())
		return
	}
	price, err := parsePlantPrice(req.PriceCents)
	if err != nil {
		response.Fail(c, err.Error())
		return
	}
	var birthday time.Time
	if req.Birthday != "" {
		t, err := time.Parse("2006-01-02", req.Birthday)
		if err != nil {
			// 如果解析失败，尝试解析完整格式，或者直接报错
			response.Fail(c, "日期格式错误，应为 YYYY-MM-DD")
			return
		}
		birthday = t
	} else {
		birthday = time.Now()
	}

	var tagIDs []uint
	for _, t := range req.Tags {
		tagIDs = append(tagIDs, t.ID)
	}

	var coverID *uint
	if req.CoverID > 0 {
		cid := req.CoverID
		coverID = &cid
	}

	plant := &model.Plant{
		PriceCents: price,
		Name:       req.Name,
		FamilyID:   req.FamilyID,
		CoverID:    coverID,
		Desc:       req.Desc,
		Birthday:   birthday,
		OpenId:     OPENID,
	}
	ctx := c.Request.Context()
	if err := service.AddPlant(ctx, plant, tagIDs); err != nil {
		response.Fail(c, "新建失败:"+err.Error())
		return
	}

	fullPlant, err := service.GetPlant(ctx, plant.ID)
	if err != nil {
		response.Success(c, plant)
		return
	}

	response.Success(c, fullPlant)
}

func UpdatePlantHandler(c *gin.Context) {
	var req UpdatePlantRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		response.FailWithCode(c, 401, "参数错误"+err.Error())
		return
	}
	updateData := make(map[string]any)
	if len(req.PriceCents) > 0 {
		price, err := parsePlantPrice(req.PriceCents)
		if err != nil {
			response.Fail(c, err.Error())
			return
		}
		if price == nil {
			updateData["price_cents"] = nil
		} else {
			updateData["price_cents"] = *price
		}
	}
	if req.Name != "" {
		updateData["name"] = req.Name
	}
	if req.Desc != "" {
		updateData["desc"] = req.Desc
	}
	if req.CoverID > 0 {
		updateData["cover_id"] = req.CoverID
	}
	if req.Birthday != "" {
		t, err := time.Parse("2006-01-02", req.Birthday)
		if err != nil {
			response.Fail(c, "日期格式错误，应为 YYYY-MM-DD")
			return
		}
		updateData["birthday"] = t
	}
	if req.DeathAt == "null" {
		updateData["death_at"] = nil
	} else if req.DeathAt != "" {
		t, err := time.Parse("2006-01-02", req.DeathAt)
		if err != nil {
			response.Fail(c, "死亡日期格式错误，应为 YYYY-MM-DD")
			return
		}
		updateData["death_at"] = t
	}

	var tagIDs []uint
	if req.Tags != nil {
		tagIDs = make([]uint, 0)
		for _, t := range req.Tags {
			tagIDs = append(tagIDs, t.ID)
		}
	}

	ctx := c.Request.Context()
	if err := service.UpdatePlant(ctx, uint(req.ID), updateData, tagIDs); err != nil {
		response.Fail(c, "更新失败:"+err.Error())
		return
	}
	response.Success(c, "更新成功")
}

func GetPlantsHandler(c *gin.Context) {
	var req GetPlantsRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		response.FailWithCode(c, 401, "参数错误"+err.Error())
		return
	}
	ctx := c.Request.Context()

	if req.Page > 0 {
		if req.PageSize <= 0 {
			req.PageSize = 20
		}
		plants, total, err := service.GetPlantsPaged(ctx, req.FamilyID, false, req.Page, req.PageSize, req.TagID, req.Keyword)
		if err != nil {
			response.Fail(c, "获取失败:"+err.Error())
			return
		}
		response.Success(c, gin.H{
			"list":  plants,
			"total": total,
		})
		return
	}

	plants, err := service.GetPlants(ctx, req.FamilyID)
	if err != nil {
		response.Fail(c, "获取失败:"+err.Error())
		return
	}
	response.Success(c, plants)
}

func GetDeadPlantsHandler(c *gin.Context) {
	var req GetPlantsRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		response.FailWithCode(c, 401, "参数错误"+err.Error())
		return
	}
	ctx := c.Request.Context()

	if req.PageSize <= 0 {
		req.PageSize = 20
	}
	if req.Page <= 0 {
		req.Page = 1
	}

	plants, total, err := service.GetPlantsPaged(ctx, req.FamilyID, true, req.Page, req.PageSize, req.TagID, req.Keyword)
	if err != nil {
		response.Fail(c, "获取失败:"+err.Error())
		return
	}
	response.Success(c, gin.H{
		"list":  plants,
		"total": total,
	})
}

func DeletePlantHandler(c *gin.Context) {
	var req plantRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		response.FailWithCode(c, 401, "参数错误"+err.Error())
		return
	}
	ctx := c.Request.Context()
	if err := service.DeletePlant(ctx, req.ID); err != nil {
		response.Fail(c, "删除失败:"+err.Error())
		return
	}
	response.Success(c, "删除成功")
}

func GetPlantHandler(c *gin.Context) {
	var req plantRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		response.FailWithCode(c, 401, "参数错误"+err.Error())
		return
	}
	ctx := c.Request.Context()
	plant, err := service.GetPlant(ctx, req.ID)
	if err != nil {
		response.Fail(c, "获取失败:"+err.Error())
		return
	}
	//生日计算
	if !plant.Birthday.IsZero() {
		endTime := time.Now()
		if plant.DeathAt != nil && !plant.DeathAt.IsZero() {
			endTime = *plant.DeathAt
		}
		duration := endTime.Sub(plant.Birthday)
		days := int64(duration.Hours() / 24)
		if days < 0 {
			days = 0
		}
		plant.DaysCount = days
	}
	response.Success(c, plant)
}
