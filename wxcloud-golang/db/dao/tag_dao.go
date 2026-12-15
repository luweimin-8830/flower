package dao

import (
	"context"
	"wxcloud-golang/db"
	"wxcloud-golang/db/bridge"
	"wxcloud-golang/db/model"

	"gorm.io/gorm"
)

func CreateTag(ctx context.Context, tag *model.Tag) error {
	if bridge.Enabled() {
		return bridge.Call(ctx, "CreateTag", tag, tag)
	}
	return execWithSpan(ctx, "INSERT", "tag", func(conn *gorm.DB) error {
		return conn.Create(tag).Error
	})
}

func DeleteTag(ctx context.Context, tagID uint) error {
	if bridge.Enabled() {
		return bridge.Call(ctx, "DeleteTag", nil, tagID)
	}
	return execWithSpan(ctx, "DELETE", "tag", func(conn *gorm.DB) error {
		return conn.Delete(&model.Tag{}, tagID).Error
	})
}

func UpdateTag(ctx context.Context, tagID uint, name string) error {
	if bridge.Enabled() {
		return bridge.Call(ctx, "UpdateTag", nil, tagID, name)
	}
	return execWithSpan(ctx, "UPDATE", "tag", func(conn *gorm.DB) error {
		return conn.Model(&model.Tag{}).Where("id = ?", tagID).Update("name", name).Error
	})
}

func UpdateSortOrder(ctx context.Context, tagIDs []uint) error {
	if bridge.Enabled() {
		return bridge.Call(ctx, "UpdateSortOrder", nil, tagIDs)
	}
	return db.DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		for index, id := range tagIDs {
			if err := tx.Model(&model.Tag{}).
				Where("id = ?", id).
				Update("sort_order", index).Error; err != nil {
				return err
			}
		}
		return nil
	})
}

func GetTagByFamilyID(ctx context.Context, familyID uint) ([]model.Tag, error) {
	if bridge.Enabled() {
		var res []model.Tag
		err := bridge.Call(ctx, "GetTagByFamilyID", &res, familyID)
		return res, err
	}
	var tags []model.Tag
	err := execWithSpan(ctx, "SELECT", "tag", func(conn *gorm.DB) error {
		return conn.Model(&model.Tag{}).
			Select("tag.*, COUNT(plant.id) AS plant_count").
			Joins("LEFT JOIN plant_tags ON plant_tags.tag_id = tag.id").
			Joins("LEFT JOIN plant ON plant.id = plant_tags.plant_id AND plant.deleted_at IS NULL").
			Where("tag.family_id = ?", familyID).
			Group("tag.id").
			Order("tag.sort_order ASC, tag.id ASC").
			Find(&tags).Error
	})

	return tags, err
}

func GetTagByID(ctx context.Context, tagID uint) (*model.Tag, error) {
	if bridge.Enabled() {
		var res *model.Tag
		err := bridge.Call(ctx, "GetTagByID", &res, tagID)
		return res, err
	}
	var tag model.Tag
	err := execWithSpan(ctx, "SELECT", "tag", func(conn *gorm.DB) error {
		return conn.First(&tag, tagID).Error
	})
	return &tag, err
}
